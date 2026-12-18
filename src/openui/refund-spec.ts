import { action, createLibrary, defineAction, defineComponent } from '@openuidev/lang-core';
import { z } from 'zod';
import { CHECK_NAMES } from '../services/readiness';
import { NOTE_KEYS, TITLE_KEYS } from './refund-messages';

/*
 * The Ask panel's OpenUI vocabulary, without renderers. The server (prompt, parser, validator, fallback) and
 * the browser (app/ui/refund-library.tsx) both import this file, so the model, the validator and the renderer
 * agree on one set of components. Props carry short references such as "rev1"; the host looks every figure up.
 */

/** Both actions only open an existing page. Nothing generated can approve, request, send, retry or cancel. */
export const openApprovalAction = defineAction({
  name: 'OpenApproval',
  description: 'Open the existing approval record page for the proposal. Only navigates.',
  params: z.object({ proposalRef: z.string().describe('The proposal reference from the facts') }),
});

export const openOperationAction = defineAction({
  name: 'OpenOperation',
  description: 'Open the existing operation timeline page for one refund operation. Only navigates.',
  params: z.object({ operationRef: z.string().describe('An operation reference from the facts') }),
});

export const ASK_ACTIONS = [openApprovalAction, openOperationAction];
export const ACTION_NAMES = ['OpenApproval', 'OpenOperation'] as const;
export type AskActionName = (typeof ACTION_NAMES)[number];

/** A Notice names one fixed note; the host supplies its words and tone from src/openui/refund-messages.ts. */
export const noticeProps = z.object({
  messageKey: z
    .enum(NOTE_KEYS)
    .describe('A note key from the Fixed messages list whose condition the facts meet'),
});

export const captureCardProps = z.object({
  captureRef: z.string().describe('The capture reference from the facts'),
});

export const evidenceListProps = z.object({
  evidenceRefs: z.array(z.string()).describe('Evidence references to show, in the order given in the facts'),
});

export const readinessChecklistProps = z.object({
  emphasis: z.enum(CHECK_NAMES).optional().describe('The one check that answers the question, if any'),
});

export const proposalSummaryProps = z.object({
  proposalRef: z.string().describe('The proposal reference from the facts'),
  showDigest: z.boolean().optional().describe('true to show the exact revision digest that was approved'),
});

export const approvalStatusProps = z.object({
  proposalRef: z.string().describe('The proposal reference from the facts'),
  onOpen: action().optional().describe('@OpenApproval with the proposal reference'),
});

export const operationTimelineProps = z.object({
  operationRefs: z.array(z.string()).describe('Every operation reference from the facts, oldest first'),
  onOpen: action().optional().describe('@OpenOperation with the operation reference to open'),
});

export const DESCRIPTIONS = {
  Answer:
    'The single root. A fixed title chosen by key and one to five blocks that answer the question, most important first.',
  Notice: 'One fixed note chosen by key. The host shows its words; the model writes none.',
  CaptureCard: 'The PayPal capture the case is about: status, captured amount and where it was read from.',
  EvidenceList: 'Admitted evidence items with their redacted text and digests.',
  ReadinessChecklist:
    'The six code-computed checks that decide whether this refund can go ahead, each pass, fail or unknown.',
  ProposalSummary:
    'The exact proposed refund: amount, reason, capture, cited evidence and optionally its digest.',
  ApprovalStatus: 'Who must approve under the policy and why, and the current request and approval state.',
  OperationTimeline:
    'Every refund operation sent to PayPal for this case, with its state and provider outcome.',
} as const;

const NoticeSpec = defineComponent({
  name: 'Notice',
  description: DESCRIPTIONS.Notice,
  props: noticeProps,
  component: null,
});
const CaptureCardSpec = defineComponent({
  name: 'CaptureCard',
  description: DESCRIPTIONS.CaptureCard,
  props: captureCardProps,
  component: null,
});
const EvidenceListSpec = defineComponent({
  name: 'EvidenceList',
  description: DESCRIPTIONS.EvidenceList,
  props: evidenceListProps,
  component: null,
});
const ReadinessChecklistSpec = defineComponent({
  name: 'ReadinessChecklist',
  description: DESCRIPTIONS.ReadinessChecklist,
  props: readinessChecklistProps,
  component: null,
});
const ProposalSummarySpec = defineComponent({
  name: 'ProposalSummary',
  description: DESCRIPTIONS.ProposalSummary,
  props: proposalSummaryProps,
  component: null,
});
const ApprovalStatusSpec = defineComponent({
  name: 'ApprovalStatus',
  description: DESCRIPTIONS.ApprovalStatus,
  props: approvalStatusProps,
  component: null,
});
const OperationTimelineSpec = defineComponent({
  name: 'OperationTimeline',
  description: DESCRIPTIONS.OperationTimeline,
  props: operationTimelineProps,
  component: null,
});

export const answerProps = z.object({
  titleKey: z
    .enum(TITLE_KEYS)
    .describe('A title key from the Fixed messages list whose condition the facts meet'),
  blocks: z
    .array(
      z.union([
        NoticeSpec.ref,
        ReadinessChecklistSpec.ref,
        CaptureCardSpec.ref,
        EvidenceListSpec.ref,
        ProposalSummarySpec.ref,
        ApprovalStatusSpec.ref,
        OperationTimelineSpec.ref,
      ]),
    )
    .describe('One to five blocks in reading order; each component at most once'),
});

const AnswerSpec = defineComponent({
  name: 'Answer',
  description: DESCRIPTIONS.Answer,
  props: answerProps,
  component: null,
});

export const COMPONENT_NAMES = [
  'Answer',
  'Notice',
  'ReadinessChecklist',
  'CaptureCard',
  'EvidenceList',
  'ProposalSummary',
  'ApprovalStatus',
  'OperationTimeline',
] as const;
export type AskComponentName = (typeof COMPONENT_NAMES)[number];

/** Renderer-free library: prompt generation and the JSON schema for the parser. */
export const askSpec = createLibrary({
  root: 'Answer',
  components: [
    AnswerSpec,
    NoticeSpec,
    ReadinessChecklistSpec,
    CaptureCardSpec,
    EvidenceListSpec,
    ProposalSummarySpec,
    ApprovalStatusSpec,
    OperationTimelineSpec,
  ],
  actions: ASK_ACTIONS,
});
