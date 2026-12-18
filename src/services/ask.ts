import { z } from 'zod';
import type { AskModel } from '../ai/openui-model';
import type { Actor } from '../auth/actor';
import type { Queryable } from '../db/pool';
import { canonicalJson, sha256Hex } from '../domain/canonical';
import { redact } from '../evidence/redact';
import type { AskHostData, AskMode, FallbackReason } from '../openui/host-data';
import {
  classifyQuestion,
  extractProgram,
  fallbackProgram,
  systemPrompt,
  validateProgram,
  type Intent,
  type ModelFacts,
} from '../openui/refund-program';
import type { AskActionName } from '../openui/refund-spec';
import { rootLogger } from '../observability/log';
import { approvalFacts, type ApprovalFacts } from './approvals';
import { listSnapshots, type PublicSnapshot } from './captures';
import { getCaseForActor } from './cases';
import { listEvidence, type PublicEvidence } from './evidence';
import { listOperations } from './execution';
import { focusCapture, refundReadiness } from './readiness';
import { listRevisions } from './revisions';

/*
 * Ask: an operator asks a question about one case and gets an OpenUI screen back. Code reads every fact
 * through the same services the case page uses; the model (when configured) only picks and orders
 * components by reference. Nothing here approves, requests, sends, retries or cancels a refund.
 */

export const AskInput = z.strictObject({ question: z.string().trim().min(1).max(500) });

type Operation = Awaited<ReturnType<typeof listOperations>>[number];

/** The case's facts as the existing services return them. */
export interface RawCaseFacts {
  readonly caseId: string;
  readonly viewerRole: Actor['role'];
  readonly approval: ApprovalFacts | null;
  /** Newest first, as listSnapshots returns them. */
  readonly snapshots: readonly PublicSnapshot[];
  readonly evidence: readonly PublicEvidence[];
  /** Oldest first, as listOperations returns them. */
  readonly operations: readonly Operation[];
  readonly now: Date;
}

export interface AskFacts {
  readonly host: AskHostData;
  readonly model: ModelFacts;
}

const LIVE_STATES = new Set(['DRAFT', 'REVIEWABLE', 'APPROVED']);

/** The revision the case page treats as current: the first live one, else the newest. */
export function focusRevisionId(revisions: readonly { id: string; state: string }[]): string | null {
  return (revisions.find((r) => LIVE_STATES.has(r.state)) ?? revisions.at(-1))?.id ?? null;
}

function hostProposal(a: ApprovalFacts, evidenceCount: number): AskHostData['proposal'] {
  return {
    ref: `rev${a.revisionNo}`,
    revisionId: a.revisionId,
    revisionNo: a.revisionNo,
    state: a.state,
    effectiveState: a.effectiveState,
    revisionDigest: a.revisionDigest,
    amountDisplay: a.amount.display,
    amountKind: a.amount.kind,
    captureId: a.capture?.captureId ?? null,
    reasonCode: a.reason.code,
    noteToPayer: a.reason.noteToPayer,
    evidenceCount,
    origin: a.origin,
    policyVersion: a.policyVersion,
    requiredApproverRole: a.requiredApproverRole,
    correctionReasons: a.correctionReasons,
    requestedAt: a.request?.requestedAt ?? null,
    approval: a.approval
      ? {
          decision: a.approval.decision,
          decidedAt: a.approval.decidedAt,
          expiresAt: a.approval.expiresAt,
          revokedAt: a.approval.revokedAt,
          live: a.approval.live,
          approvalDigest: a.approval.approvalDigest,
        }
      : null,
  };
}

/** Pure: turns service outputs into browser facts (with figures) and model facts (refs and states only). */
export function buildAskFacts(raw: RawCaseFacts): AskFacts {
  const a = raw.approval;
  const readiness = refundReadiness({
    approval: a,
    snapshots: raw.snapshots,
    evidence: raw.evidence,
    operations: raw.operations,
    now: raw.now,
  });
  // The same capture the readiness checks judge, so the card and the checklist never disagree.
  const snap = focusCapture({ approval: a, snapshots: raw.snapshots });
  const cited = new Set(a?.evidenceDigests ?? []);
  const host: AskHostData = {
    caseId: raw.caseId,
    viewerRole: raw.viewerRole,
    capture: snap
      ? {
          ref: 'cap1',
          captureId: snap.captureId,
          status: snap.status,
          amount: { currency: snap.amount.currency, value: snap.amount.value },
          source: snap.source,
          fetchedAt: snap.fetchedAt,
        }
      : null,
    evidence: raw.evidence.map((e, i) => ({
      ref: `ev${i + 1}`,
      id: e.id,
      kind: e.kind,
      digest: e.digest,
      redactedText: e.redactedText,
      originalBytes: e.originalBytes,
      admittedAt: e.admittedAt,
      cited: cited.has(e.digest),
    })),
    proposal: a ? hostProposal(a, a.evidenceDigests.length) : null,
    operations: raw.operations.map((o, i) => ({
      ref: `op${i + 1}`,
      id: o.id,
      revisionId: o.revisionId,
      state: o.state,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      refundId: o.refundId ?? null,
      nextReconcileAt: o.nextReconcileAt,
      escalatedAt: o.escalatedAt,
      forProposal: !!a && o.revisionId === a.revisionId,
    })),
    readiness,
  };
  const actions: AskActionName[] = [];
  if (host.proposal) actions.push('OpenApproval');
  if (host.operations.length > 0) actions.push('OpenOperation');
  const model: ModelFacts = {
    viewerRole: raw.viewerRole,
    capture: host.capture ? { ref: host.capture.ref, status: host.capture.status } : null,
    evidence: host.evidence.map((e) => ({ ref: e.ref, kind: e.kind, cited: e.cited })),
    proposal: host.proposal
      ? {
          ref: host.proposal.ref,
          state: host.proposal.effectiveState,
          amountKind: host.proposal.amountKind,
          requiredApproverRole: host.proposal.requiredApproverRole,
          approvalRequested: host.proposal.requestedAt !== null,
          approvalLive: readiness.checks.some((c) => c.name === 'revision_approved' && c.status === 'pass'),
        }
      : null,
    operations: host.operations.map((o) => ({ ref: o.ref, state: o.state, forProposal: o.forProposal })),
    readiness: {
      verdict: readiness.verdict,
      checks: readiness.checks.map((c) => ({ name: c.name, status: c.status })),
    },
    actions,
  };
  return { host, model };
}

/** Reads the case through the existing, tenant-scoped services. Throws 404 for a case outside the tenant. */
export async function gatherAskFacts(
  db: Queryable,
  actor: Actor,
  caseId: string,
  now: Date,
): Promise<AskFacts> {
  const kase = await getCaseForActor(db, actor, caseId);
  const [revisions, snapshots, evidence, operations] = await Promise.all([
    listRevisions(db, actor, kase.id),
    listSnapshots(db, actor, kase.id),
    listEvidence(db, actor, kase.id),
    listOperations(db, actor, kase.id),
  ]);
  const focus = focusRevisionId(revisions);
  const approval = focus ? await approvalFacts(db, actor, focus) : null;
  return buildAskFacts({
    caseId: kase.id,
    viewerRole: actor.role,
    approval,
    snapshots,
    evidence,
    operations,
    now,
  });
}

export interface AskAnswer {
  readonly intent: Intent;
  readonly program: string;
  readonly mode: AskMode;
  readonly reason?: FallbackReason;
  readonly host: AskHostData;
  readonly factsDigest: string;
}

/**
 * The question is the operator's own words. It is redacted like evidence and every number is masked before it
 * leaves the server, and angle brackets are escaped so it cannot close its tag.
 */
export function userMessage(question: string, facts: ModelFacts): string {
  const safe = redact(question)
    .text.replace(/\p{N}/gu, '#')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
  return `<question>${safe}</question>\n<facts>${JSON.stringify(facts)}</facts>`;
}

/** One model call at most. Any failure or invalid output falls back to the labelled code-built program. */
export async function answerQuestion(
  facts: AskFacts,
  question: string,
  model: AskModel | null,
): Promise<Omit<AskAnswer, 'host' | 'factsDigest'>> {
  const intent = classifyQuestion(question);
  const fallback = (reason: FallbackReason) => ({
    intent,
    program: fallbackProgram(intent, facts.model),
    mode: 'replay' as const,
    reason,
  });
  if (!model) return fallback('no_key');
  let program: string;
  try {
    program = extractProgram(await model(systemPrompt(), userMessage(question, facts.model)));
  } catch (e) {
    rootLogger.log('warn', 'ask.provider_unavailable', { error: e instanceof Error ? e.name : 'unknown' });
    return fallback('provider_unavailable');
  }
  const check = validateProgram(program, facts.model);
  if (!check.ok) {
    rootLogger.log('warn', 'ask.invalid_output', { errorCount: check.errors.length });
    return fallback('invalid_output');
  }
  return { intent, program, mode: 'live' };
}

export interface AskDeps {
  readonly pool: Queryable;
  readonly model: AskModel | null;
  readonly now?: () => Date;
}

export async function askCase(
  deps: AskDeps,
  actor: Actor,
  caseId: string,
  input: unknown,
): Promise<AskAnswer> {
  const { question } = AskInput.parse(input);
  const facts = await gatherAskFacts(deps.pool, actor, caseId, deps.now?.() ?? new Date());
  const answer = await answerQuestion(facts, question, deps.model);
  return { ...answer, host: facts.host, factsDigest: sha256Hex(canonicalJson(facts.host)) };
}
