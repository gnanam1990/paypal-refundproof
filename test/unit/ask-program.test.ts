import { describe, expect, it } from 'vitest';
import {
  classifyQuestion,
  extractProgram,
  fallbackProgram,
  MAX_PROGRAM_CHARS,
  validateProgram,
  type ModelFacts,
} from '../../src/openui/refund-program';
import { noteMessage, titleText } from '../../src/openui/refund-messages';
import { CHECK_NAMES } from '../../src/services/readiness';

const DEMO = {
  readiness: 'Can I refund this?',
  approver: 'Why does this need an admin?',
  attempt: 'What happened to the last attempt?',
  approved: 'Show me exactly what was approved',
} as const;

function modelFacts(over: Partial<ModelFacts> = {}): ModelFacts {
  return {
    viewerRole: 'OPERATOR',
    capture: { ref: 'cap1', status: 'COMPLETED' },
    evidence: [
      { ref: 'ev1', kind: 'SUPPORT_MESSAGE', cited: true },
      { ref: 'ev2', kind: 'ORDER_NOTE', cited: false },
    ],
    proposal: {
      ref: 'rev1',
      state: 'APPROVED',
      amountKind: 'EXACT',
      requiredApproverRole: 'ADMIN',
      approvalRequested: true,
      approvalLive: true,
    },
    operations: [
      { ref: 'op1', state: 'PROVIDER_TERMINAL_NOT_APPLIED', forProposal: false },
      { ref: 'op2', state: 'OUTCOME_UNKNOWN', forProposal: true },
    ],
    readiness: {
      verdict: 'BLOCKED',
      checks: CHECK_NAMES.map((name) => ({ name, status: name === 'operation_state' ? 'fail' : 'pass' })),
    },
    actions: ['OpenApproval', 'OpenOperation'],
    ...over,
  };
}

const errorsOf = (program: string, f: ModelFacts = modelFacts()) => validateProgram(program, f).errors;

describe('classifyQuestion', () => {
  it('maps the four demo questions to four different intents', () => {
    expect(classifyQuestion(DEMO.readiness)).toBe('readiness');
    expect(classifyQuestion(DEMO.approver)).toBe('approver');
    expect(classifyQuestion(DEMO.attempt)).toBe('attempt');
    expect(classifyQuestion(DEMO.approved)).toBe('approved');
  });

  it('falls back to an overview for anything else', () => {
    expect(classifyQuestion('hello')).toBe('overview');
  });
});

describe('fallbackProgram', () => {
  it('builds a valid, different screen for each demo question', () => {
    const f = modelFacts();
    const programs = Object.values(DEMO).map((q) => fallbackProgram(classifyQuestion(q), f));
    for (const p of programs) expect(validateProgram(p, f)).toEqual({ ok: true, errors: [] });
    expect(new Set(programs).size).toBe(4);
    expect(programs[0]).toContain('ReadinessChecklist(');
    expect(programs[1]).toContain('ApprovalStatus("rev1"');
    expect(programs[2]).toContain('OperationTimeline(["op1", "op2"], @OpenOperation("op2"))');
    expect(programs[3]).toContain('ProposalSummary("rev1", true)');
  });

  it('writes no sentence of its own: every title and notice is a fixed message key', () => {
    const f = modelFacts();
    for (const intent of ['readiness', 'approver', 'attempt', 'approved', 'overview'] as const) {
      const p = fallbackProgram(intent, f);
      const title = /Answer\("([^"]*)"/.exec(p)?.[1];
      expect(titleText(title)).not.toBeNull();
      for (const [, key] of p.matchAll(/Notice\("([^"]*)"\)/g)) expect(noteMessage(key)).not.toBeNull();
      expect(p).not.toMatch(/Notice\("[^"]*",/);
    }
  });

  it('stays valid on an empty case with no proposal, capture, evidence or operations', () => {
    const empty = modelFacts({
      capture: null,
      evidence: [],
      proposal: null,
      operations: [],
      actions: [],
      readiness: { verdict: 'BLOCKED', checks: CHECK_NAMES.map((name) => ({ name, status: 'fail' })) },
    });
    for (const intent of ['readiness', 'approver', 'attempt', 'approved', 'overview'] as const) {
      const p = fallbackProgram(intent, empty);
      expect(validateProgram(p, empty)).toEqual({ ok: true, errors: [] });
      expect(p).not.toMatch(/@Open/);
    }
  });
});

describe('validateProgram', () => {
  const ok = [
    'root = Answer("why_admin", [status, note])',
    'status = ApprovalStatus("rev1", @OpenApproval("rev1"))',
    'note = Notice("admin_required")',
  ].join('\n');

  it('accepts a well-formed program that only uses known refs and offered actions', () => {
    expect(errorsOf(ok)).toEqual([]);
  });

  it('rejects a ref that is not in the facts', () => {
    expect(errorsOf(ok.replace('ApprovalStatus("rev1"', 'ApprovalStatus("rev9"'))).toContain(
      'proposalRef references an unknown ref',
    );
  });

  it('rejects an action that was not offered or that targets another ref', () => {
    const noApproval = modelFacts({ actions: ['OpenOperation'] });
    expect(errorsOf(ok, noApproval)).toContain('action OpenApproval was not offered');
    const crossed =
      'root = Answer("refund_attempts", [t])\nt = OperationTimeline(["op1", "op2"], @OpenApproval("rev1"))';
    expect(errorsOf(crossed)).toContain('action OpenApproval is not allowed here');
  });

  it('rejects the generic chat actions', () => {
    const chat =
      'root = Answer("refund_attempts", [t])\nt = OperationTimeline(["op1", "op2"], @ToAssistant("retry it"))';
    expect(validateProgram(chat, modelFacts()).ok).toBe(false);
    const url =
      'root = Answer("refund_attempts", [t])\nt = OperationTimeline(["op1", "op2"], @OpenUrl("https://x.test"))';
    expect(validateProgram(url, modelFacts()).ok).toBe(false);
  });

  it('rejects an unknown component', () => {
    const p = 'root = Answer("case_overview", [b])\nb = RefundButton("rev1")';
    expect(validateProgram(p, modelFacts()).ok).toBe(false);
  });

  it('rejects any free text in a title or notice, so no wording can slip past a filter', () => {
    for (const text of [
      'You can now send this refund.',
      'This refund is safe to execute.',
      'Approved, go for it',
      'above fifty, i.e. 50.00 USD',
      'see www.example.test',
      'from jane@example.test',
      'ADMIN_REQUIRED',
      'toString',
    ]) {
      // The OpenUI parser refuses a value outside the key enum and drops that statement.
      const note = validateProgram(
        ok.replace('Notice("admin_required")', `Notice(${JSON.stringify(text)})`),
        modelFacts(),
      );
      expect(note.ok).toBe(false);
      expect(note.errors).toContain('parse: type-mismatch');
      const title = validateProgram(
        ok.replace('Answer("why_admin"', `Answer(${JSON.stringify(text)}`),
        modelFacts(),
      );
      expect(title.ok).toBe(false);
      expect(title.errors).toContain('parse: type-mismatch');
    }
  });

  it('rejects a notice or title with no key at all', () => {
    expect(errorsOf(ok.replace('Notice("admin_required")', 'Notice()'))).toContain('parse: missing-required');
    const untitled = validateProgram(ok.replace('Answer("why_admin", ', 'Answer('), modelFacts());
    expect(untitled.ok).toBe(false);
    expect(untitled.errors.some((e) => e.startsWith('parse: '))).toBe(true);
  });

  it('rejects a fixed message that does not match the case facts', () => {
    // The facts say BLOCKED and ADMIN, so these true-sounding keys would contradict the code.
    expect(errorsOf(ok.replace('Notice("admin_required")', 'Notice("verdict_ready")'))).toContain(
      'notice verdict_ready does not apply to this case',
    );
    expect(errorsOf(ok.replace('Notice("admin_required")', 'Notice("approver_can_approve")'))).toContain(
      'notice approver_can_approve does not apply to this case',
    );
    expect(errorsOf(ok.replace('Answer("why_admin"', 'Answer("all_checks_pass"'))).toContain(
      'title all_checks_pass does not apply to this case',
    );
  });

  it('takes the notice tone from the table, not from the model', () => {
    const toned = ok.replace('Notice("admin_required")', 'Notice("admin_required", "ok")');
    expect(errorsOf(toned)).toContain('parse: excess-args');
  });

  it('requires a timeline to list every operation in order, so no attempt is hidden', () => {
    const hidden = 'root = Answer("refund_attempts", [t])\nt = OperationTimeline(["op2"])';
    expect(errorsOf(hidden)).toContain('operationRefs must list every operation in order');
  });

  it('refuses an answer that is only a model-written notice', () => {
    const onlyNote = 'root = Answer("cannot_go_ahead_yet", [n])\nn = Notice("verdict_blocked")';
    expect(errorsOf(onlyNote)).toContain('an answer needs at least one fact component');
  });

  it('refuses the same component twice and more than five blocks', () => {
    const twice =
      'root = Answer("readiness_checks", [a, b])\na = ReadinessChecklist()\nb = ReadinessChecklist()';
    expect(errorsOf(twice)).toContain('ReadinessChecklist appears more than once');
    const many = [
      'root = Answer("case_overview", [a, b, c, d, e, g])',
      'a = ReadinessChecklist()',
      'b = CaptureCard("cap1")',
      'c = EvidenceList(["ev1"])',
      'd = ProposalSummary("rev1")',
      'e = ApprovalStatus("rev1")',
      'g = OperationTimeline(["op1", "op2"])',
    ].join('\n');
    expect(errorsOf(many)).toContain('an answer holds one to five blocks');
  });

  it('rejects empty, oversized, incomplete and unrooted programs', () => {
    expect(validateProgram('', modelFacts()).ok).toBe(false);
    expect(validateProgram('x'.repeat(MAX_PROGRAM_CHARS + 1), modelFacts()).ok).toBe(false);
    expect(validateProgram('root = Answer("Checks", [a', modelFacts()).ok).toBe(false);
    expect(validateProgram('a = ReadinessChecklist()', modelFacts()).ok).toBe(false);
  });
});

describe('extractProgram', () => {
  it('takes the first fenced block, or the whole reply', () => {
    expect(extractProgram('Here:\n```openui\nroot = Answer("A", [])\n```\nthanks')).toBe(
      'root = Answer("A", [])',
    );
    expect(extractProgram('  root = Answer("A", [])  ')).toBe('root = Answer("A", [])');
  });
});
