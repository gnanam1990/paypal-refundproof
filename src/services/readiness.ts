import { compareMoney, formatMoney, isCurrencyCode, money, MoneyError, parseMoney } from '../domain/money';
import type { ApprovalFacts } from './approvals';
import type { PublicSnapshot } from './captures';
import type { PublicEvidence } from './evidence';

/**
 * "Can I refund this?" answered by code, never by a model. Each check reads only the outputs of approvalFacts,
 * listSnapshots, listEvidence and listOperations, and says pass, fail or unknown with a plain reason. The
 * server still enforces every rule again when someone approves or sends; this is an explanation, not a gate.
 */
export const CHECK_NAMES = [
  'capture_status',
  'amount_within_capture',
  'evidence_present',
  'revision_approved',
  'approver_role',
  'operation_state',
] as const;
export type CheckName = (typeof CHECK_NAMES)[number];
export type CheckStatus = 'pass' | 'fail' | 'unknown';
export type ReadinessVerdict = 'READY' | 'BLOCKED' | 'NOT_YET';

export interface ReadinessCheck {
  readonly name: CheckName;
  readonly status: CheckStatus;
  readonly reason: string;
}

export interface Readiness {
  readonly verdict: ReadinessVerdict;
  readonly checks: readonly ReadinessCheck[];
}

/** The fields of a listOperations row that readiness reads. */
export interface OperationSummary {
  readonly id: string;
  readonly revisionId: string;
  readonly state: string;
  readonly createdAt: string;
}

export interface ReadinessFacts {
  /** approvalFacts for the revision in focus, or null when the case has no proposal. */
  readonly approval: ApprovalFacts | null;
  /** listSnapshots: newest first. */
  readonly snapshots: readonly PublicSnapshot[];
  readonly evidence: readonly Pick<PublicEvidence, 'id' | 'digest'>[];
  /** listOperations: oldest first. */
  readonly operations: readonly OperationSummary[];
  readonly now: Date;
}

const REFUNDABLE = new Set(['COMPLETED', 'PARTIALLY_REFUNDED']);
/** Prior operations that provably moved no money (both need durable evidence to be entered). */
const NO_EFFECT = new Set(['PROVIDER_TERMINAL_NOT_APPLIED', 'CANCELLED_BEFORE_DISPATCH']);

const result = (name: CheckName, status: CheckStatus, reason: string): ReadinessCheck => ({
  name,
  status,
  reason,
});

/** The snapshot the revision is bound to; with no proposal, the newest one (as the case page shows). */
export function focusCapture(f: Pick<ReadinessFacts, 'approval' | 'snapshots'>): PublicSnapshot | null {
  if (f.approval) return f.approval.capture;
  return f.snapshots[0] ?? null;
}

function captureStatus(capture: PublicSnapshot | null): ReadinessCheck {
  if (!capture) return result('capture_status', 'fail', 'No capture snapshot is on this case yet.');
  if (REFUNDABLE.has(capture.status)) {
    return result('capture_status', 'pass', `Capture ${capture.captureId} is ${capture.status}.`);
  }
  return result(
    'capture_status',
    'fail',
    `Capture ${capture.captureId} is ${capture.status}; PayPal only refunds COMPLETED or PARTIALLY_REFUNDED captures.`,
  );
}

function amountWithinCapture(approval: ApprovalFacts | null, capture: PublicSnapshot | null): ReadinessCheck {
  const name = 'amount_within_capture';
  if (!approval) return result(name, 'unknown', 'No proposal yet, so there is no amount to check.');
  if (approval.amount.kind === 'FULL') {
    return result(name, 'pass', 'A full refund returns what is left of the capture and never more.');
  }
  if (!capture) return result(name, 'unknown', 'The proposal has no capture snapshot to compare against.');
  const asked = `${approval.amount.value} ${approval.amount.currency}`;
  const held = `${capture.amount.value} ${capture.amount.currency}`;
  if (approval.amount.currency !== capture.amount.currency) {
    return result(name, 'fail', `The proposal is in ${approval.amount.currency}; the capture is ${held}.`);
  }
  let cmp: number;
  try {
    cmp = compareMoney(
      parseMoney(approval.amount.value, approval.amount.currency),
      parseMoney(capture.amount.value, capture.amount.currency),
    );
  } catch (e) {
    if (e instanceof MoneyError) return result(name, 'unknown', `The amount cannot be read: ${e.message}.`);
    throw e;
  }
  if (cmp > 0) return result(name, 'fail', `${asked} is more than the captured ${held}.`);
  if (capture.status === 'PARTIALLY_REFUNDED') {
    return result(
      name,
      'unknown',
      `${asked} is within the captured ${held}, but the capture was already partly refunded; PayPal checks what is left.`,
    );
  }
  return result(name, 'pass', `${asked} is within the captured ${held}.`);
}

function evidencePresent(f: ReadinessFacts): ReadinessCheck {
  const name = 'evidence_present';
  if (f.evidence.length === 0) return result(name, 'fail', 'No evidence has been admitted to this case.');
  const admitted = new Set(f.evidence.map((e) => e.digest));
  if (!f.approval) {
    return result(
      name,
      'pass',
      `${f.evidence.length} evidence item(s) admitted; no proposal cites them yet.`,
    );
  }
  const missing = f.approval.evidenceDigests.filter((d) => !admitted.has(d));
  if (missing.length > 0) {
    return result(
      name,
      'fail',
      `The proposal cites ${missing.length} evidence item(s) that are not on this case.`,
    );
  }
  if (f.approval.evidenceDigests.length === 0) {
    return result(name, 'fail', 'The proposal cites no evidence.');
  }
  return result(
    name,
    'pass',
    `All ${f.approval.evidenceDigests.length} evidence item(s) the proposal cites are on this case.`,
  );
}

function isLiveApproval(a: ApprovalFacts, now: Date): boolean {
  const ap = a.approval;
  return (
    a.effectiveState === 'APPROVED' &&
    !!ap &&
    ap.decision === 'APPROVED' &&
    ap.live &&
    !ap.revokedAt &&
    new Date(ap.expiresAt) > now
  );
}

const STATE_REASON: Record<string, string> = {
  DRAFT: 'The revision is a DRAFT; nobody has asked for approval yet.',
  REVIEWABLE: 'The revision is REVIEWABLE; it is waiting for an approver.',
  REJECTED: 'The revision was REJECTED (or its approval was revoked).',
  EXPIRED: 'The approval EXPIRED before anything was sent; a new revision needs a new approval.',
  SUPERSEDED: 'The revision was SUPERSEDED by a newer one.',
};

function revisionApproved(approval: ApprovalFacts | null, now: Date): ReadinessCheck {
  const name = 'revision_approved';
  if (!approval) return result(name, 'fail', 'There is no proposal on this case.');
  if (isLiveApproval(approval, now)) {
    return result(
      name,
      'pass',
      `Revision ${approval.revisionNo} is approved until ${approval.approval!.expiresAt}.`,
    );
  }
  const state = approval.effectiveState === 'APPROVED' ? 'EXPIRED' : approval.effectiveState;
  return result(name, 'fail', STATE_REASON[state] ?? `The revision is ${state}.`);
}

/** Why the policy needs this role, in the policy's own terms. */
function roleRule(a: ApprovalFacts): string {
  const currency = a.amount.currency;
  const limit = a.policy.adminRequiredAboveMinor[currency];
  if (limit === undefined || !isCurrencyCode(currency)) {
    return `${a.policyVersion} sets no limit for ${currency}, so an ADMIN must approve`;
  }
  const limitText = `${formatMoney(money(currency, BigInt(limit)))} ${currency}`;
  return a.requiredApproverRole === 'ADMIN'
    ? `the amount is above the ${limitText} limit in ${a.policyVersion}, so an ADMIN must approve`
    : `the amount is at or under the ${limitText} limit in ${a.policyVersion}, so an APPROVER or ADMIN may approve`;
}

function approverRole(approval: ApprovalFacts | null, now: Date): ReadinessCheck {
  const name = 'approver_role';
  if (!approval) return result(name, 'unknown', 'No proposal yet, so no approver rule applies.');
  const rule = roleRule(approval);
  if (isLiveApproval(approval, now)) {
    return result(
      name,
      'pass',
      `Needs ${approval.requiredApproverRole}: ${rule}. The server checked this role.`,
    );
  }
  return result(name, 'unknown', `Needs ${approval.requiredApproverRole}: ${rule}. No live approval yet.`);
}

function operationState(f: ReadinessFacts): ReadinessCheck {
  const name = 'operation_state';
  const revisionId = f.approval?.revisionId;
  const own = revisionId ? f.operations.filter((o) => o.revisionId === revisionId) : [];
  const latest = own.at(-1);
  if (latest) {
    return result(
      name,
      'fail',
      `This revision already has operation ${latest.id} in state ${latest.state}; it is never sent twice.`,
    );
  }
  const risky = f.operations.filter((o) => !NO_EFFECT.has(o.state));
  if (risky.length > 0) {
    const o = risky.at(-1)!;
    return result(
      name,
      'fail',
      `An earlier operation (${o.id}, ${o.state}) may have moved money; nothing new is sent until it settles.`,
    );
  }
  if (f.operations.length > 0) {
    return result(name, 'pass', 'Every earlier operation is proven not to have moved money.');
  }
  return result(name, 'pass', 'Nothing has been sent to PayPal for this case.');
}

export function refundReadiness(f: ReadinessFacts): Readiness {
  const capture = focusCapture(f);
  const checks = [
    captureStatus(capture),
    amountWithinCapture(f.approval, capture),
    evidencePresent(f),
    revisionApproved(f.approval, f.now),
    approverRole(f.approval, f.now),
    operationState(f),
  ];
  const verdict: ReadinessVerdict = checks.some((c) => c.status === 'fail')
    ? 'BLOCKED'
    : checks.some((c) => c.status === 'unknown')
      ? 'NOT_YET'
      : 'READY';
  return { verdict, checks };
}
