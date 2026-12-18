import { describe, expect, it } from 'vitest';
import {
  NOTE_KEYS,
  NOTE_MESSAGES,
  noteMessage,
  TITLE_KEYS,
  TITLE_MESSAGES,
  titleText,
} from '../../src/openui/refund-messages';
import {
  fallbackProgram,
  INTENTS,
  systemPrompt,
  validateProgram,
  type ModelFacts,
} from '../../src/openui/refund-program';
import { OPERATION_STATES } from '../../src/domain/states';
import { CHECK_NAMES } from '../../src/services/readiness';

/*
 * Every sentence the Ask panel shows comes from these two tables. The model only picks a key, so these tests
 * check the tables themselves: no figures, no addresses, no links, and no sentence that says a refund may go
 * ahead. The pattern below is a test oracle only; the product no longer filters model text, it has none.
 */
const PERMISSION_CLAIM =
  /\b(you (can|may|should) (now )?(refund|approve|send|retry|execute|proceed)|(can|may) (now )?(go ahead|proceed)|(safe|ok|okay|clear|cleared|fine) to (refund|send|approve|execute|retry|proceed|go)|ready to (refund|send|go|execute|proceed|approve))\b/i;

function facts(over: Partial<ModelFacts> = {}): ModelFacts {
  return {
    viewerRole: 'OPERATOR',
    capture: { ref: 'cap1', status: 'COMPLETED' },
    evidence: [{ ref: 'ev1', kind: 'SUPPORT_MESSAGE', cited: true }],
    proposal: {
      ref: 'rev1',
      state: 'APPROVED',
      amountKind: 'EXACT',
      requiredApproverRole: 'ADMIN',
      approvalRequested: true,
      approvalLive: true,
    },
    operations: [{ ref: 'op1', state: 'OUTCOME_UNKNOWN', forProposal: true }],
    readiness: {
      verdict: 'BLOCKED',
      checks: CHECK_NAMES.map((name) => ({ name, status: name === 'operation_state' ? 'fail' : 'pass' })),
    },
    actions: ['OpenApproval', 'OpenOperation'],
    ...over,
  };
}

const allTexts = [
  ...TITLE_KEYS.map((k) => ['title', k, TITLE_MESSAGES[k].text, 80] as const),
  ...NOTE_KEYS.map((k) => ['note', k, NOTE_MESSAGES[k].text, 160] as const),
];

describe('fixed Ask messages', () => {
  it('has short snake_case keys and no key in both tables', () => {
    for (const key of [...TITLE_KEYS, ...NOTE_KEYS]) expect(key).toMatch(/^[a-z][a-z_]{2,39}$/);
    expect(TITLE_KEYS.filter((k) => (NOTE_KEYS as readonly string[]).includes(k))).toEqual([]);
    expect(Object.keys(TITLE_MESSAGES).sort()).toEqual([...TITLE_KEYS].sort());
    expect(Object.keys(NOTE_MESSAGES).sort()).toEqual([...NOTE_KEYS].sort());
  });

  it.each(allTexts)(
    '%s %s carries no figures, addresses, links or permission claims',
    (_k, _key, text, max) => {
      expect(text.trim()).toBe(text);
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(max);
      expect(text).not.toMatch(/\p{N}/u);
      expect(text).not.toContain('@');
      expect(text).not.toMatch(/(\w+:\/\/|www\.|<\s*\/?\s*[a-z])/i);
      expect(text).not.toMatch(PERMISSION_CLAIM);
    },
  );

  it('looks up text by key and returns null for anything else, including free text', () => {
    expect(titleText('all_checks_pass')).toBe('Every check passes');
    expect(noteMessage('verdict_blocked')).toEqual({
      text: 'At least one check fails. Nothing is sent from this panel.',
      tone: 'warn',
    });
    for (const bad of ['You can refund this now.', 'toString', '__proto__', '', 7, null, undefined]) {
      expect(titleText(bad)).toBeNull();
      expect(noteMessage(bad)).toBeNull();
    }
  });

  it('ties each verdict message to the code-computed verdict', () => {
    const verdicts = ['READY', 'BLOCKED', 'NOT_YET'] as const;
    const titles = {
      READY: 'all_checks_pass',
      BLOCKED: 'cannot_go_ahead_yet',
      NOT_YET: 'checks_not_settled',
    } as const;
    const notes = { READY: 'verdict_ready', BLOCKED: 'verdict_blocked', NOT_YET: 'verdict_not_yet' } as const;
    for (const actual of verdicts) {
      const f = facts({ readiness: { verdict: actual, checks: facts().readiness.checks } });
      for (const v of verdicts) {
        expect(TITLE_MESSAGES[titles[v]].applies(f)).toBe(v === actual);
        expect(NOTE_MESSAGES[notes[v]].applies(f)).toBe(v === actual);
      }
    }
  });

  it('offers a reassuring (ok) note only when every check passes or PayPal confirmed the refund', () => {
    const blocked = facts();
    const okNotes = NOTE_KEYS.filter((k) => NOTE_MESSAGES[k].tone === 'ok');
    expect(okNotes.length).toBeGreaterThan(0);
    expect(okNotes.filter((k) => NOTE_MESSAGES[k].applies(blocked))).toEqual([]);
  });

  it('matches approval notes to the policy and attempt notes to the last operation', () => {
    const admin = facts();
    expect(NOTE_MESSAGES.admin_required.applies(admin)).toBe(true);
    expect(NOTE_MESSAGES.approver_can_approve.applies(admin)).toBe(false);
    const approver = facts({ proposal: { ...admin.proposal!, requiredApproverRole: 'APPROVER' } });
    expect(NOTE_MESSAGES.admin_required.applies(approver)).toBe(false);
    expect(NOTE_MESSAGES.approver_can_approve.applies(approver)).toBe(true);
    expect(NOTE_MESSAGES.op_outcome_unknown.applies(admin)).toBe(true);
    expect(NOTE_MESSAGES.op_confirmed.applies(admin)).toBe(false);
    expect(NOTE_MESSAGES.nothing_sent.applies(admin)).toBe(false);
    expect(NOTE_MESSAGES.nothing_sent.applies(facts({ operations: [] }))).toBe(true);
  });
});

describe('fallback screens across every kind of case', () => {
  const proposals = [
    null,
    ...(['APPROVER', 'ADMIN'] as const).flatMap((role) =>
      [true, false].map((live) => ({
        ref: 'rev1',
        state: live ? 'APPROVED' : 'REVIEWABLE',
        amountKind: 'EXACT' as const,
        requiredApproverRole: role,
        approvalRequested: live,
        approvalLive: live,
      })),
    ),
  ];
  const operationSets = [
    [],
    ...OPERATION_STATES.map((state) => [{ ref: 'op1', state, forProposal: true }]),
    [
      { ref: 'op1', state: 'CONFIRMED', forProposal: false },
      { ref: 'op2', state: 'PROVIDER_TERMINAL_NOT_APPLIED', forProposal: true },
    ],
  ];
  const cases: ModelFacts[] = [];
  for (const verdict of ['READY', 'BLOCKED', 'NOT_YET'] as const)
    for (const proposal of proposals)
      for (const operations of operationSets)
        for (const withRecords of [true, false])
          cases.push(
            facts({
              readiness: { verdict, checks: facts().readiness.checks },
              proposal,
              operations,
              capture: withRecords ? facts().capture : null,
              evidence: withRecords ? facts().evidence : [],
              actions: withRecords ? ['OpenApproval', 'OpenOperation'] : [],
            }),
          );

  it('builds a valid screen for every intent, so a fallback never fails its own validator', () => {
    for (const f of cases)
      for (const intent of INTENTS) {
        const p = fallbackProgram(intent, f);
        expect({ intent, f, result: validateProgram(p, f) }).toMatchObject({ result: { ok: true } });
      }
  });

  it('can use every title and note key for at least one case', () => {
    for (const key of TITLE_KEYS) expect(cases.some((f) => TITLE_MESSAGES[key].applies(f))).toBe(true);
    for (const key of NOTE_KEYS) expect(cases.some((f) => NOTE_MESSAGES[key].applies(f))).toBe(true);
  });

  it('gives every operation state exactly one attempt note', () => {
    const opNotes = NOTE_KEYS.filter((k) => k.startsWith('op_'));
    for (const state of OPERATION_STATES) {
      const f = facts({ operations: [{ ref: 'op1', state, forProposal: true }] });
      expect(opNotes.filter((k) => NOTE_MESSAGES[k].applies(f))).toHaveLength(1);
    }
  });
});

describe('Ask system prompt lists the fixed messages', () => {
  const prompt = systemPrompt();

  it('shows every key with its exact text, and says the model writes no text', () => {
    for (const key of TITLE_KEYS) expect(prompt).toContain(`${key}: "${TITLE_MESSAGES[key].text}"`);
    for (const key of NOTE_KEYS) expect(prompt).toContain(`${key}: "${NOTE_MESSAGES[key].text}"`);
    expect(prompt).toMatch(/you write no text/i);
  });
});
