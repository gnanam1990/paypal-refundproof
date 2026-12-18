import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  answerProps,
  approvalStatusProps,
  askSpec,
  captureCardProps,
  COMPONENT_NAMES,
  evidenceListProps,
  noticeProps,
  operationTimelineProps,
  proposalSummaryProps,
  readinessChecklistProps,
} from '../../src/openui/refund-spec';
import { systemPrompt } from '../../src/openui/refund-program';

describe('Ask spec: each component schema takes a valid fixture and refuses a bad one', () => {
  const cases = [
    [
      'Notice',
      noticeProps,
      { messageKey: 'verdict_blocked' },
      { messageKey: 'This refund is safe to execute.' },
    ],
    ['CaptureCard', captureCardProps, { captureRef: 'cap1' }, { captureRef: 7 }],
    ['EvidenceList', evidenceListProps, { evidenceRefs: ['ev1', 'ev2'] }, { evidenceRefs: 'ev1' }],
    ['ReadinessChecklist', readinessChecklistProps, { emphasis: 'approver_role' }, { emphasis: 'vibes' }],
    [
      'ProposalSummary',
      proposalSummaryProps,
      { proposalRef: 'rev1', showDigest: true },
      { showDigest: true },
    ],
    ['ApprovalStatus', approvalStatusProps, { proposalRef: 'rev1' }, {}],
    ['OperationTimeline', operationTimelineProps, { operationRefs: ['op1'] }, { operationRefs: [1] }],
    ['Answer', answerProps, { titleKey: 'why_admin', blocks: [] }, { title: 'Refund now', blocks: [] }],
  ] as const;

  for (const [name, schema, good, bad] of cases) {
    it(name, () => {
      expect(schema.safeParse(good).success).toBe(true);
      expect(schema.safeParse(bad).success).toBe(false);
    });
  }

  it('declares exactly the planned components and navigation-only actions', () => {
    expect([...COMPONENT_NAMES].sort()).toEqual(
      [
        'Answer',
        'ApprovalStatus',
        'CaptureCard',
        'EvidenceList',
        'Notice',
        'OperationTimeline',
        'ProposalSummary',
        'ReadinessChecklist',
      ].sort(),
    );
    expect([...ACTION_NAMES]).toEqual(['OpenApproval', 'OpenOperation']);
    for (const name of COMPONENT_NAMES) expect(askSpec.prompt()).toContain(`${name}(`);
  });
});

describe('Ask system prompt', () => {
  const prompt = systemPrompt();

  it('lists only the two navigation actions and drops the generic chat actions', () => {
    expect(prompt).toContain('@OpenApproval(proposalRef)');
    expect(prompt).toContain('@OpenOperation(operationRef)');
    expect(prompt).not.toMatch(/@ToAssistant\(message/);
    expect(prompt).not.toMatch(/@OpenUrl\(url/);
    expect(prompt).not.toContain('Button(');
  });

  it('tells the model it cannot approve, send or judge readiness', () => {
    expect(prompt).toMatch(/never approve/i);
    expect(prompt).toMatch(/ReadinessChecklist/);
    expect(prompt).toMatch(/you write no text/i);
  });
});
