import type { ModelFacts } from './refund-validate';

/*
 * Every sentence the Ask panel shows, written in code. A program names a title or a note by key; the model never
 * writes a sentence, so there is no wording for a filter to miss. Each message also says when it is true, and the
 * validator refuses a key whose condition the case's code-computed facts do not meet. The server (prompt,
 * validator, fallback) and the browser (renderer) both read this file, so it imports nothing at runtime.
 */

export type MessageTone = 'info' | 'warn' | 'ok';

export interface FixedMessage {
  readonly text: string;
  /** When the message is true, in words, for the model's prompt. */
  readonly rule: string;
  /** The same condition, checked against the facts by the validator. */
  readonly applies: (f: ModelFacts) => boolean;
}

export interface FixedNote extends FixedMessage {
  readonly tone: MessageTone;
}

const always = () => true;
const verdictIs = (v: ModelFacts['readiness']['verdict']) => (f: ModelFacts) => f.readiness.verdict === v;
const hasProposal = (f: ModelFacts) => f.proposal !== null;
const noProposal = (f: ModelFacts) => f.proposal === null;
const hasOperations = (f: ModelFacts) => f.operations.length > 0;
const lastOperationIn =
  (...states: readonly string[]) =>
  (f: ModelFacts) => {
    const last = f.operations.at(-1);
    return last !== undefined && states.includes(last.state);
  };

export const TITLE_KEYS = [
  'all_checks_pass',
  'cannot_go_ahead_yet',
  'checks_not_settled',
  'readiness_checks',
  'case_overview',
  'no_approval_rule_yet',
  'why_admin',
  'who_can_approve',
  'no_refund_sent_yet',
  'last_attempt',
  'refund_attempts',
  'nothing_proposed_yet',
  'exactly_approved',
  'exactly_proposed',
  'capture_details',
  'case_evidence',
] as const;
export type TitleKey = (typeof TITLE_KEYS)[number];

export const TITLE_MESSAGES: Readonly<Record<TitleKey, FixedMessage>> = {
  all_checks_pass: {
    text: 'Every check passes',
    rule: 'only when the readiness verdict is READY',
    applies: verdictIs('READY'),
  },
  cannot_go_ahead_yet: {
    text: 'This refund cannot go ahead yet',
    rule: 'only when the readiness verdict is BLOCKED',
    applies: verdictIs('BLOCKED'),
  },
  checks_not_settled: {
    text: 'Some checks are not settled',
    rule: 'only when the readiness verdict is NOT_YET',
    applies: verdictIs('NOT_YET'),
  },
  readiness_checks: { text: 'Readiness checks for this refund', rule: 'any case', applies: always },
  case_overview: { text: 'What this case holds', rule: 'any case', applies: always },
  no_approval_rule_yet: {
    text: 'No approval rule applies yet',
    rule: 'only when there is no proposal',
    applies: noProposal,
  },
  why_admin: {
    text: 'Why this refund needs an admin',
    rule: 'only when the proposal requires an ADMIN',
    applies: (f) => f.proposal?.requiredApproverRole === 'ADMIN',
  },
  who_can_approve: {
    text: 'Who can approve this refund',
    rule: 'only when there is a proposal',
    applies: hasProposal,
  },
  no_refund_sent_yet: {
    text: 'No refund has been sent yet',
    rule: 'only when there are no operations',
    applies: (f) => !hasOperations(f),
  },
  last_attempt: {
    text: 'What happened to the last attempt',
    rule: 'only when there is at least one operation',
    applies: hasOperations,
  },
  refund_attempts: {
    text: 'Refund attempts on this case',
    rule: 'only when there is at least one operation',
    applies: hasOperations,
  },
  nothing_proposed_yet: {
    text: 'Nothing has been proposed yet',
    rule: 'only when there is no proposal',
    applies: noProposal,
  },
  exactly_approved: {
    text: 'Exactly what was approved',
    rule: 'only when the proposal has a live approval',
    applies: (f) => f.proposal?.approvalLive === true,
  },
  exactly_proposed: {
    text: 'Exactly what was proposed',
    rule: 'only when there is a proposal',
    applies: hasProposal,
  },
  capture_details: {
    text: 'The PayPal capture',
    rule: 'only when there is a capture',
    applies: (f) => f.capture !== null,
  },
  case_evidence: {
    text: 'Evidence on this case',
    rule: 'only when there is evidence',
    applies: (f) => f.evidence.length > 0,
  },
};

const UNKNOWN_OUTCOME =
  'The outcome is not known yet. RefundProof keeps asking PayPal and will not send again.';

export const NOTE_KEYS = [
  'verdict_ready',
  'verdict_blocked',
  'verdict_not_yet',
  'no_proposal_no_rule',
  'admin_required',
  'approver_can_approve',
  'nothing_sent',
  'op_confirmed',
  'op_outcome_unknown',
  'op_exhausted',
  'op_not_applied',
  'op_cancelled',
  'op_in_flight',
  'no_proposal_yet',
  'no_live_approval',
  'rules_checked_again',
  'panel_only_explains',
] as const;
export type NoteKey = (typeof NOTE_KEYS)[number];

/** The note for the latest operation's state; any state not listed gets op_in_flight. */
export const OPERATION_NOTE: Readonly<Partial<Record<string, NoteKey>>> = {
  CONFIRMED: 'op_confirmed',
  OUTCOME_UNKNOWN: 'op_outcome_unknown',
  RECONCILING: 'op_outcome_unknown',
  EXHAUSTED: 'op_exhausted',
  PROVIDER_TERMINAL_NOT_APPLIED: 'op_not_applied',
  CANCELLED_BEFORE_DISPATCH: 'op_cancelled',
};

/** The note key for an operation state, using own keys only. */
export function operationNoteKey(state: string): NoteKey {
  return Object.hasOwn(OPERATION_NOTE, state) ? (OPERATION_NOTE[state] as NoteKey) : 'op_in_flight';
}

export const NOTE_MESSAGES: Readonly<Record<NoteKey, FixedNote>> = {
  verdict_ready: {
    text: 'Every check passes. Sending still happens only from the refund workflow.',
    tone: 'ok',
    rule: 'only when the readiness verdict is READY',
    applies: verdictIs('READY'),
  },
  verdict_blocked: {
    text: 'At least one check fails. Nothing is sent from this panel.',
    tone: 'warn',
    rule: 'only when the readiness verdict is BLOCKED',
    applies: verdictIs('BLOCKED'),
  },
  verdict_not_yet: {
    text: 'Nothing fails, but some checks cannot be settled yet.',
    tone: 'info',
    rule: 'only when the readiness verdict is NOT_YET',
    applies: verdictIs('NOT_YET'),
  },
  no_proposal_no_rule: {
    text: 'There is no proposal yet, so no approval rule applies.',
    tone: 'info',
    rule: 'only when there is no proposal',
    applies: noProposal,
  },
  admin_required: {
    text: 'The policy sends this amount to an admin. An approver cannot approve it.',
    tone: 'info',
    rule: 'only when the proposal requires an ADMIN',
    applies: (f) => f.proposal?.requiredApproverRole === 'ADMIN',
  },
  approver_can_approve: {
    text: 'The policy limit lets an approver or an admin decide on this amount.',
    tone: 'info',
    rule: 'only when the proposal requires an APPROVER',
    applies: (f) => f.proposal?.requiredApproverRole === 'APPROVER',
  },
  nothing_sent: {
    text: 'Nothing has been sent to PayPal for this case.',
    tone: 'info',
    rule: 'only when there are no operations',
    applies: (f) => !hasOperations(f),
  },
  op_confirmed: {
    text: 'PayPal confirmed the latest attempt. Nothing else will be sent for it.',
    tone: 'ok',
    rule: 'only when the last operation is CONFIRMED',
    applies: lastOperationIn('CONFIRMED'),
  },
  op_outcome_unknown: {
    text: UNKNOWN_OUTCOME,
    tone: 'warn',
    rule: 'only when the last operation is OUTCOME_UNKNOWN or RECONCILING',
    applies: lastOperationIn('OUTCOME_UNKNOWN', 'RECONCILING'),
  },
  op_exhausted: {
    text: 'Lookups stopped without an answer. Escalate or ask for more lookups on the operation page.',
    tone: 'warn',
    rule: 'only when the last operation is EXHAUSTED',
    applies: lastOperationIn('EXHAUSTED'),
  },
  op_not_applied: {
    text: 'PayPal did not apply the latest attempt. No money moved for that attempt.',
    tone: 'info',
    rule: 'only when the last operation is PROVIDER_TERMINAL_NOT_APPLIED',
    applies: lastOperationIn('PROVIDER_TERMINAL_NOT_APPLIED'),
  },
  op_cancelled: {
    text: 'The latest attempt was cancelled before it was sent. No money moved for it.',
    tone: 'info',
    rule: 'only when the last operation is CANCELLED_BEFORE_DISPATCH',
    applies: lastOperationIn('CANCELLED_BEFORE_DISPATCH'),
  },
  op_in_flight: {
    text: 'The latest attempt is queued or in flight under one fixed request.',
    tone: 'info',
    rule: 'only when the last operation is in any other state',
    applies: (f) => hasOperations(f) && !lastOperationIn(...Object.keys(OPERATION_NOTE))(f),
  },
  no_proposal_yet: {
    text: 'There is no proposal on this case yet.',
    tone: 'info',
    rule: 'only when there is no proposal',
    applies: noProposal,
  },
  no_live_approval: {
    text: 'This proposal has no live approval yet.',
    tone: 'warn',
    rule: 'only when there is a proposal without a live approval',
    applies: (f) => f.proposal !== null && !f.proposal.approvalLive,
  },
  rules_checked_again: {
    text: 'The server checks every rule again on approve and send.',
    tone: 'info',
    rule: 'any case',
    applies: always,
  },
  panel_only_explains: {
    text: 'This panel only explains the case. It never approves, sends or retries a refund.',
    tone: 'info',
    rule: 'any case',
    applies: always,
  },
};

const isOwnKey = (table: object, key: unknown): key is string =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);

export const isTitleKey = (key: unknown): key is TitleKey => isOwnKey(TITLE_MESSAGES, key);
export const isNoteKey = (key: unknown): key is NoteKey => isOwnKey(NOTE_MESSAGES, key);

/** The fixed text for a title key, or null for anything that is not a key (free text included). */
export function titleText(key: unknown): string | null {
  return isTitleKey(key) ? TITLE_MESSAGES[key].text : null;
}

/** The fixed text and tone for a note key, or null for anything that is not a key (free text included). */
export function noteMessage(key: unknown): { readonly text: string; readonly tone: MessageTone } | null {
  if (!isNoteKey(key)) return null;
  const { text, tone } = NOTE_MESSAGES[key];
  return { text, tone };
}

/** The prompt section that lists every key, its exact text and when it may be used. */
export function messagePromptSection(): string {
  const line = (key: string, m: FixedMessage) => `- ${key}: "${m.text}" (${m.rule})`;
  return [
    '## Fixed messages',
    '',
    'You write no text. Answer takes a title key and Notice takes a note key from these lists. The host shows the exact words; a key whose condition the facts do not meet is refused.',
    '',
    'Title keys:',
    ...TITLE_KEYS.map((k) => line(k, TITLE_MESSAGES[k])),
    '',
    'Note keys:',
    ...NOTE_KEYS.map((k) => line(k, NOTE_MESSAGES[k])),
    '',
    '',
  ].join('\n');
}
