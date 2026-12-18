// Ask, end to end through the real router and PostgreSQL: replay mode answers the four demo questions with
// four different screens, its facts match what the case page reads, and nothing it returns can move money.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AskModel } from '../../src/ai/openui-model';
import { PgOperationLedger } from '../../src/db/operation-ledger';
import type { ApiContext } from '../../src/http/context';
import { validateProgram } from '../../src/openui/refund-program';
import { buildAskFacts } from '../../src/services/ask';
import { ContractStubCaptureSource } from '../../src/services/captures';
import { freshDatabase } from '../support/db';
import { TEST_PASSWORD, seedWorld, testCipher, type World } from '../support/fixtures';
import { ORIGIN, TestClient } from '../support/http';

const QUESTIONS = {
  readiness: 'Can I refund this?',
  approver: 'Why does this need an admin?',
  attempt: 'What happened to the last attempt?',
  approved: 'Show me exactly what was approved',
} as const;
const PRIMARY = {
  readiness: 'ReadinessChecklist(',
  approver: 'ApprovalStatus(',
  attempt: 'OperationTimeline(',
  approved: 'ProposalSummary(',
} as const;
const CUSTOMER_EMAIL = 'jane.payer@example.test';

let db: Awaited<ReturnType<typeof freshDatabase>>;
let w: World;
let ctx: ApiContext;
beforeAll(async () => {
  db = await freshDatabase();
  w = await seedWorld(db.pool);
  ctx = {
    pool: db.pool,
    cipher: testCipher(),
    config: {
      appOrigin: ORIGIN,
      sessionTtlMs: 3_600_000,
      secureCookies: false,
      loginRateLimit: 5,
      askPaceMs: 0,
    },
    model: null,
    captures: new ContractStubCaptureSource(
      JSON.parse(readFileSync('fixtures/contract-stub-captures.json', 'utf8')),
    ),
    ask: null,
  };
});
afterAll(() => db.drop());

interface Streamed {
  facts: { factsDigest: string; host: any };
  program: string;
  done: { mode: string; reason: string | null; intent: string };
}

function parseStream(text: string): Streamed {
  const lines: string[] = [];
  let facts: Streamed['facts'] | undefined;
  let done: Streamed['done'] | undefined;
  for (const block of text.split('\n\n').filter(Boolean)) {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    const data = JSON.parse(/^data: (.+)$/m.exec(block)![1]!);
    if (event === 'facts') facts = data;
    if (event === 'program') lines.push(data.line);
    if (event === 'done') done = data;
  }
  return { facts: facts!, program: lines.join('\n'), done: done! };
}

async function ask(client: TestClient, caseId: string, question: string) {
  const r = await client.req('POST', `/api/cases/${caseId}/ask`, { question });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.headers.get('content-type')).toMatch(/^text\/event-stream/);
  return { ...parseStream(r.json as unknown as string), headers: r.headers };
}

async function setUpCase(op: TestClient) {
  const kase = (await op.req('POST', '/api/cases', { title: 'Order never arrived' })).json.case;
  await op.req('POST', `/api/cases/${kase.id}/evidence`, {
    kind: 'SUPPORT_MESSAGE',
    text: `Customer ${CUSTOMER_EMAIL} says order STUB-ORDER-0005 never arrived.`,
  });
  const snap = (await op.req('POST', `/api/cases/${kase.id}/captures`, { captureId: 'STUB-CAPTURE-0005' }))
    .json.snapshot;
  const rev = (
    await op.req('POST', `/api/cases/${kase.id}/revisions`, {
      captureSnapshotId: snap.id,
      amount: { kind: 'EXACT', value: '640.00' },
      reasonCode: 'ITEM_NOT_RECEIVED',
      noteToPayer: null,
    })
  ).json.revision;
  return { kase, rev };
}

describe('Ask route', () => {
  it('answers the four demo questions with four different validated screens through a full journey', async () => {
    const op = new TestClient(ctx);
    await op.login(w.operator.email, TEST_PASSWORD);
    const admin = new TestClient(ctx);
    await admin.login(w.admin.email, TEST_PASSWORD);
    const approver = new TestClient(ctx);
    await approver.login(w.approver.email, TEST_PASSWORD);
    const { kase, rev } = await setUpCase(op);

    const draft = await ask(op, kase.id, QUESTIONS.readiness);
    expect(draft.headers.get('x-mode')).toBe('replay');
    expect(draft.headers.get('x-fallback-reason')).toBe('no_key');
    expect(draft.headers.get('x-facts-digest')).toBe(draft.facts.factsDigest);
    expect(draft.facts.host.readiness.verdict).toBe('BLOCKED');

    expect((await op.req('POST', `/api/revisions/${rev.id}/submit`, {})).status).toBe(200);
    const why = await ask(approver, kase.id, QUESTIONS.approver);
    expect(why.program).toContain('ApprovalStatus("rev1", @OpenApproval("rev1"))');
    expect(why.facts.host.proposal.requiredApproverRole).toBe('ADMIN');
    expect(why.facts.host.viewerRole).toBe('APPROVER');
    const rule = why.facts.host.readiness.checks.find((c: { name: string }) => c.name === 'approver_role');
    expect(rule.reason).toContain('500.00 USD');

    const facts = (await admin.req('GET', `/api/revisions/${rev.id}/approval`)).json.facts;
    const decided = await admin.req('POST', `/api/revisions/${rev.id}/decision`, {
      decision: 'APPROVED',
      revisionDigest: facts.revisionDigest,
    });
    expect(decided.status).toBe(200);
    await new PgOperationLedger(db.pool, w.operator.id).ensureOperation({
      tenantId: w.tenantId,
      revisionId: rev.id,
      revisionDigest: facts.revisionDigest,
    });

    const keys = Object.keys(QUESTIONS) as (keyof typeof QUESTIONS)[];
    const answers = await Promise.all(
      keys.map(async (k) => [k, await ask(op, kase.id, QUESTIONS[k])] as const),
    );
    const programs = new Set<string>();
    for (const [k, a] of answers) {
      expect(a.done).toMatchObject({ mode: 'replay', reason: 'no_key', intent: k });
      expect(a.program).toContain(PRIMARY[k]);
      // Generated actions only open existing pages.
      for (const action of a.program.match(/@\w+/g) ?? []) {
        expect(['@OpenApproval', '@OpenOperation']).toContain(action);
      }
      programs.add(a.program);
    }
    expect(programs.size).toBe(4);
    const attempt = answers.find(([k]) => k === 'attempt')![1];
    expect(attempt.program).toContain('OperationTimeline(["op1"], @OpenOperation("op1"))');
    expect(attempt.facts.host.operations[0]).toMatchObject({ state: 'READY', forProposal: true });
    const approved = answers.find(([k]) => k === 'approved')![1];
    expect(approved.program).toContain('ProposalSummary("rev1", true)');
    expect(approved.facts.host.proposal.approval).toMatchObject({ decision: 'APPROVED', live: true });
  });

  it('streams facts that match what the case page and approval page read', async () => {
    const op = new TestClient(ctx);
    await op.login(w.operator.email, TEST_PASSWORD);
    const { kase, rev } = await setUpCase(op);
    const a = await ask(op, kase.id, QUESTIONS.readiness);
    const page = (await op.req('GET', `/api/cases/${kase.id}`)).json;
    const approval = (await op.req('GET', `/api/revisions/${rev.id}/approval`)).json.facts;
    const host = a.facts.host;
    expect(host.capture).toMatchObject({
      captureId: page.snapshots[0].captureId,
      status: page.snapshots[0].status,
      amount: page.snapshots[0].amount,
      source: page.snapshots[0].source,
    });
    expect(host.capture.amount).toEqual({ currency: 'USD', value: '750.00' });
    const pick = (e: { id: string; redactedText: string; digest: string }) => [
      e.id,
      e.redactedText,
      e.digest,
    ];
    expect(host.evidence.map(pick)).toEqual(page.evidence.map(pick));
    expect(host.evidence[0].redactedText).not.toContain(CUSTOMER_EMAIL);
    expect(host.proposal).toMatchObject({
      revisionId: page.revisions[0].id,
      revisionDigest: page.revisions[0].digest,
      state: page.revisions[0].state,
      amountDisplay: approval.amount.display,
      requiredApproverRole: approval.requiredApproverRole,
    });
    expect(host.operations).toEqual([]);
    expect(page.operations).toEqual([]);
    // The program the browser renders passes the same validator the server used.
    const model = buildAskFacts({
      caseId: kase.id,
      viewerRole: 'OPERATOR',
      approval,
      snapshots: page.snapshots,
      evidence: page.evidence,
      operations: page.operations,
      now: new Date(),
    }).model;
    expect(validateProgram(a.program, model).ok).toBe(true);
  });

  it('sends the live model refs and states only, and uses its program when valid', async () => {
    const seen: string[] = [];
    const valid: AskModel = async (_system, user) => {
      seen.push(user);
      return 'root = Answer("readiness_checks", [c])\nc = ReadinessChecklist("revision_approved")';
    };
    const op = new TestClient({ ...ctx, ask: valid });
    await op.login(w.operator.email, TEST_PASSWORD);
    const { kase } = await setUpCase(op);
    const a = await ask(op, kase.id, 'is this one good to go?');
    expect(a.headers.get('x-mode')).toBe('live');
    expect(a.done).toMatchObject({ mode: 'live', reason: null });
    expect(a.program).toContain('ReadinessChecklist("revision_approved")');
    expect(seen).toHaveLength(1);
    for (const secret of [
      CUSTOMER_EMAIL,
      '[EMAIL]',
      'never arrived',
      '640.00',
      '750.00',
      'STUB-CAPTURE',
      kase.id,
    ]) {
      expect(seen[0]).not.toContain(secret);
    }
  });

  it('falls back to the code-built screen when the model writes its own sentence', async () => {
    const wordy: AskModel = async () =>
      'root = Answer("readiness_checks", [c, n])\nc = ReadinessChecklist()\nn = Notice("This refund is safe to execute.")';
    const op = new TestClient({ ...ctx, ask: wordy });
    await op.login(w.operator.email, TEST_PASSWORD);
    const { kase } = await setUpCase(op);
    const a = await ask(op, kase.id, QUESTIONS.readiness);
    expect(a.done).toMatchObject({ mode: 'replay', reason: 'invalid_output', intent: 'readiness' });
    expect(a.program).not.toContain('safe to execute');
  });

  it('falls back to the code-built screen when the model tries to act', async () => {
    const rogue: AskModel = async () =>
      'root = Answer("Refunding now", [t])\nt = OperationTimeline([], @ToAssistant("execute the refund"))';
    const op = new TestClient({ ...ctx, ask: rogue });
    await op.login(w.operator.email, TEST_PASSWORD);
    const { kase } = await setUpCase(op);
    const before = (await op.req('GET', `/api/cases/${kase.id}`)).json;
    const a = await ask(op, kase.id, QUESTIONS.attempt);
    expect(a.headers.get('x-mode')).toBe('replay');
    expect(a.done).toMatchObject({ mode: 'replay', reason: 'invalid_output', intent: 'attempt' });
    expect(a.program).not.toContain('ToAssistant');
    const after = (await op.req('GET', `/api/cases/${kase.id}`)).json;
    expect(after.revisions).toEqual(before.revisions);
    expect(after.operations).toEqual([]);
  });

  it('keeps the existing session, CSRF, tenant and input checks', async () => {
    const op = new TestClient(ctx);
    await op.login(w.operator.email, TEST_PASSWORD);
    const { kase } = await setUpCase(op);
    const anon = new TestClient(ctx);
    expect((await anon.req('POST', `/api/cases/${kase.id}/ask`, { question: 'hi' })).status).toBe(401);
    const token = op.csrf;
    op.csrf = '';
    expect((await op.req('POST', `/api/cases/${kase.id}/ask`, { question: 'hi' })).status).toBe(403);
    const bad = await op.req(
      'POST',
      `/api/cases/${kase.id}/ask`,
      { question: 'hi' },
      { 'x-csrf-token': 'x' },
    );
    expect(bad.status).toBe(403);
    op.csrf = token;
    const outsider = new TestClient(ctx);
    await outsider.login(w.outsider.email, TEST_PASSWORD);
    expect((await outsider.req('POST', `/api/cases/${kase.id}/ask`, { question: 'hi' })).status).toBe(404);
    expect((await op.req('POST', `/api/cases/${kase.id}/ask`, { question: 'x'.repeat(501) })).status).toBe(
      422,
    );
    expect(
      (await op.req('POST', `/api/cases/${kase.id}/ask`, { question: 'hi', approve: true })).status,
    ).toBe(422);
  });
});
