import { createParser } from '@openuidev/lang-core';
import type { CheckName, CheckStatus, ReadinessVerdict } from '../services/readiness';
import { askSpec, NOTICE_TONES, type AskActionName } from './refund-spec';

/** The facts the model sees: references, states and booleans. No figures, IDs, digests or free text. */
export interface ModelFacts {
  readonly viewerRole: 'OPERATOR' | 'APPROVER' | 'ADMIN';
  readonly capture: { readonly ref: string; readonly status: string } | null;
  readonly evidence: readonly { readonly ref: string; readonly kind: string; readonly cited: boolean }[];
  readonly proposal: {
    readonly ref: string;
    readonly state: string;
    readonly amountKind: 'EXACT' | 'FULL';
    readonly requiredApproverRole: 'APPROVER' | 'ADMIN';
    readonly approvalRequested: boolean;
    readonly approvalLive: boolean;
  } | null;
  readonly operations: readonly {
    readonly ref: string;
    readonly state: string;
    readonly forProposal: boolean;
  }[];
  readonly readiness: {
    readonly verdict: ReadinessVerdict;
    readonly checks: readonly { readonly name: CheckName; readonly status: CheckStatus }[];
  };
  /** Navigation actions this case can offer. */
  readonly actions: readonly AskActionName[];
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export const MAX_PROGRAM_CHARS = 12_000;
const MAX_NODES = 40;
const MAX_DEPTH = 6;
const MAX_BLOCKS = 5;
const MAX_NOTICE_CHARS = 160;
const MAX_TITLE_CHARS = 80;
const URL_PATTERN = /(\w+:\/\/|www\.|javascript:|data:|<\s*\/?\s*[a-z])/i;
/** Model notes explain; only the readiness checks may say whether a refund can go ahead. */
const PERMISSION_PATTERN =
  /\b(you (can|may|should) (now )?(refund|approve|send|retry|execute|proceed)|(can|may) (now )?(go ahead|proceed)|(safe|ok|okay|clear|cleared|fine) to (refund|send|approve|execute|retry|proceed|go)|ready to (refund|send|go|execute|proceed|approve))\b/i;
const BLOCK_COMPONENTS = new Set([
  'Notice',
  'ReadinessChecklist',
  'CaptureCard',
  'EvidenceList',
  'ProposalSummary',
  'ApprovalStatus',
  'OperationTimeline',
]);

type ElementNode = { type: 'element'; typeName: string; props: Record<string, unknown> };
type ActionNode = { k: 'Comp'; name: string; args: { k: string; v: unknown }[] };

const isElement = (v: unknown): v is ElementNode =>
  typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'element';
const isAction = (v: unknown): v is ActionNode =>
  typeof v === 'object' && v !== null && (v as { k?: unknown }).k === 'Comp';

/** Walks the parsed program and fails closed on anything outside the case's facts. */
class ProgramChecker {
  readonly errors: string[] = [];
  private nodes = 0;
  private readonly evidence: Set<string>;
  private readonly operations: readonly string[];
  private readonly actions: Set<string>;

  constructor(private readonly facts: ModelFacts) {
    this.evidence = new Set(facts.evidence.map((e) => e.ref));
    this.operations = facts.operations.map((o) => o.ref);
    this.actions = new Set(facts.actions);
  }

  private fail(message: string): void {
    if (!this.errors.includes(message)) this.errors.push(message);
  }

  private exact(value: unknown, expected: string | undefined, field: string): void {
    if (typeof value !== 'string' || expected === undefined || value !== expected) {
      this.fail(`${field} references an unknown ref`);
    }
  }

  private refList(value: unknown, field: string, known: ReadonlySet<string>): string[] {
    const refs = Array.isArray(value) ? value : [];
    if (refs.length === 0) this.fail(`${field} needs at least one ref`);
    if (new Set(refs).size !== refs.length) this.fail(`${field} lists a ref twice`);
    if (refs.some((r) => typeof r !== 'string' || !known.has(r)))
      this.fail(`${field} references an unknown ref`);
    return refs.filter((r): r is string => typeof r === 'string');
  }

  private action(
    props: Record<string, unknown>,
    key: string,
    name: AskActionName,
    allowed: readonly string[],
  ) {
    const value = props[key];
    if (value === undefined || value === null) return;
    if (!isAction(value)) return this.fail(`${key} must be a single action`);
    if (value.name !== name) return this.fail(`action ${value.name} is not allowed here`);
    if (!this.actions.has(name)) this.fail(`action ${name} was not offered`);
    const [arg, ...rest] = value.args ?? [];
    if (!arg || arg.k !== 'Str' || typeof arg.v !== 'string' || rest.length > 0) {
      return this.fail(`action ${name} needs exactly one ref`);
    }
    if (!allowed.includes(arg.v)) this.fail(`action ${name} targets an unknown ref`);
  }

  /** Short plain text the model may write. Every figure stays with host components. */
  private plainText(value: unknown, kind: string, max: number): void {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '') this.fail(`${kind} needs text`);
    if (text.length > max) this.fail(`${kind} text is too long`);
    // \p{N} covers digits in every script, so no amount, date or ID slips through.
    if (/\p{N}/u.test(text)) this.fail(`${kind} text must not contain digits`);
    if (URL_PATTERN.test(text)) this.fail('text contains a URL or markup');
    if (text.includes('@')) this.fail(`${kind} text must not contain an address`);
    if (PERMISSION_PATTERN.test(text)) this.fail(`${kind} text must not say a refund may go ahead`);
  }

  private answer(props: Record<string, unknown>, depth: number): void {
    if (depth !== 1) this.fail('Answer must be the root');
    this.plainText(props.title, 'title', MAX_TITLE_CHARS);
    const blocks = Array.isArray(props.blocks) ? props.blocks.filter(isElement) : [];
    if (blocks.length === 0 || blocks.length > MAX_BLOCKS) this.fail(`an answer holds one to five blocks`);
    if (!blocks.some((b) => b.typeName !== 'Notice'))
      this.fail('an answer needs at least one fact component');
    const seen = new Set<string>();
    for (const b of blocks) {
      if (seen.has(b.typeName)) this.fail(`${b.typeName} appears more than once`);
      seen.add(b.typeName);
    }
  }

  private component(node: ElementNode, depth: number): void {
    const p = node.props ?? {};
    const proposal = this.facts.proposal?.ref;
    switch (node.typeName) {
      case 'Answer':
        return this.answer(p, depth);
      case 'Notice':
        this.plainText(p.text, 'notice', MAX_NOTICE_CHARS);
        if (
          p.tone !== undefined &&
          p.tone !== null &&
          !(NOTICE_TONES as readonly unknown[]).includes(p.tone)
        ) {
          this.fail('notice tone is unknown');
        }
        return;
      case 'ReadinessChecklist':
        return;
      case 'CaptureCard':
        return this.exact(p.captureRef, this.facts.capture?.ref, 'captureRef');
      case 'EvidenceList':
        this.refList(p.evidenceRefs, 'evidenceRefs', this.evidence);
        return;
      case 'ProposalSummary':
        return this.exact(p.proposalRef, proposal, 'proposalRef');
      case 'ApprovalStatus':
        this.exact(p.proposalRef, proposal, 'proposalRef');
        return this.action(p, 'onOpen', 'OpenApproval', proposal ? [proposal] : []);
      case 'OperationTimeline': {
        const refs = this.refList(p.operationRefs, 'operationRefs', new Set(this.operations));
        const complete =
          refs.length === this.operations.length && refs.every((r, i) => r === this.operations[i]);
        if (!complete) this.fail('operationRefs must list every operation in order');
        return this.action(p, 'onOpen', 'OpenOperation', this.operations);
      }
      default:
        this.fail(`unknown component ${node.typeName}`);
    }
  }

  visit(value: unknown, depth: number): void {
    if (Array.isArray(value)) return value.forEach((item) => this.visit(item, depth));
    if (!isElement(value)) return;
    this.nodes += 1;
    if (this.nodes > MAX_NODES) return this.fail('too many nodes');
    if (depth > MAX_DEPTH) return this.fail('nesting is too deep');
    if (depth > 1 && !BLOCK_COMPONENTS.has(value.typeName)) this.fail(`${value.typeName} cannot be a block`);
    this.component(value, depth);
    for (const child of Object.values(value.props ?? {})) this.visit(child, depth + 1);
  }
}

const parser = createParser(askSpec.toJSONSchema(), 'Answer');

/** Parses with the OpenUI SDK, then fails closed on anything the case's facts do not allow. */
export function validateProgram(program: string, facts: ModelFacts): ValidationResult {
  if (program.length > MAX_PROGRAM_CHARS) return { ok: false, errors: ['program exceeds the size bound'] };
  if (program.trim() === '') return { ok: false, errors: ['empty program'] };
  const parsed = parser.parse(program);
  const errors: string[] = [];
  if (parsed.meta.incomplete) errors.push('program is incomplete');
  if (parsed.meta.errors.length > 0) errors.push(...parsed.meta.errors.map((e) => `parse: ${e.code}`));
  if (parsed.meta.unresolved.length > 0) errors.push('program has unresolved references');
  if (parsed.meta.orphaned.length > 0) errors.push('program has unused statements');
  if (!parsed.root || parsed.root.typeName !== 'Answer') errors.push('root must be one Answer');
  if (parsed.root) {
    const checker = new ProgramChecker(facts);
    checker.visit(parsed.root, 1);
    errors.push(...checker.errors);
  }
  return { ok: errors.length === 0, errors };
}
