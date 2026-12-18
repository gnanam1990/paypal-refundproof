'use client';

import { createLibrary, defineComponent, useTriggerAction } from '@openuidev/react-lang';
import { createContext, useContext } from 'react';
import type { AskHostData } from '../../src/openui/host-data';
import { noteMessage, titleText } from '../../src/openui/refund-messages';
import {
  answerProps,
  approvalStatusProps,
  ASK_ACTIONS,
  captureCardProps,
  DESCRIPTIONS,
  evidenceListProps,
  noticeProps,
  operationTimelineProps,
  proposalSummaryProps,
  readinessChecklistProps,
} from '../../src/openui/refund-spec';
import type { CheckName, CheckStatus } from '../../src/services/readiness';
import { Digest, Icon, REASONS, Status, when } from './components';

/** The host side of an answer: the facts every component reads, and who chose the fixed notes. */
export interface AskView {
  readonly host: AskHostData | null;
  readonly noteAuthor: 'model' | 'code';
}

export const AskViewContext = createContext<AskView>({ host: null, noteAuthor: 'code' });
const useHost = () => useContext(AskViewContext).host;

const CHECK_LABELS: Record<CheckName, string> = {
  capture_status: 'Capture can be refunded',
  amount_within_capture: 'Amount is within the capture',
  evidence_present: 'Evidence is on the case',
  revision_approved: 'Revision is approved and not expired',
  approver_role: 'Approver role meets the policy',
  operation_state: 'Nothing is already in flight',
};

const CHECK_ICON: Record<CheckStatus, ['check' | 'stop' | 'clock', string, string]> = {
  pass: ['check', 'Pass', 'ok'],
  fail: ['stop', 'Fail', 'bad'],
  unknown: ['clock', 'Unknown', 'warn'],
};

const SOURCE_LABEL: Record<string, string> = {
  PAYPAL_SANDBOX: 'PayPal sandbox',
  CONTRACT_STUB: 'Contract stub (labelled development fixture)',
};

const Notice = defineComponent({
  name: 'Notice',
  description: DESCRIPTIONS.Notice,
  props: noticeProps,
  component: function NoticeView({ props }) {
    const author = useContext(AskViewContext).noteAuthor;
    const note = noteMessage(props.messageKey);
    if (!note) return null;
    return (
      <p className={`ask-notice ${note.tone}`}>
        {note.text}
        <span className="ask-note-author">
          {author === 'model' ? 'Fixed note, chosen by the model' : 'Fixed note'}
        </span>
      </p>
    );
  },
});

const ReadinessChecklist = defineComponent({
  name: 'ReadinessChecklist',
  description: DESCRIPTIONS.ReadinessChecklist,
  props: readinessChecklistProps,
  component: function ReadinessChecklistView({ props }) {
    const host = useHost();
    if (!host) return null;
    const verdict = host.readiness.verdict;
    return (
      <div className="ask-block" data-testid="ask-readiness">
        <h4>
          Readiness checks{' '}
          <Status
            state={verdict === 'READY' ? 'APPROVED' : verdict === 'BLOCKED' ? 'BLOCKED' : 'REVIEWABLE'}
            label={verdict === 'READY' ? 'All pass' : verdict === 'BLOCKED' ? 'Blocked' : 'Not settled'}
          />
        </h4>
        <ul className="ask-checks">
          {host.readiness.checks.map((c) => {
            const [icon, word, tone] = CHECK_ICON[c.status];
            return (
              <li key={c.name} className={c.name === props.emphasis ? 'is-emphasis' : undefined}>
                <span className={`status ${tone}`}>
                  <Icon name={icon} />
                  {word}
                </span>
                <span>
                  <strong>{CHECK_LABELS[c.name]}</strong>
                  <small>{c.reason}</small>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="small muted">
          Computed by RefundProof's code. The server checks every rule again on approve and send.
        </p>
      </div>
    );
  },
});

const CaptureCard = defineComponent({
  name: 'CaptureCard',
  description: DESCRIPTIONS.CaptureCard,
  props: captureCardProps,
  component: function CaptureCardView({ props }) {
    const c = useHost()?.capture;
    if (!c || c.ref !== props.captureRef) return null;
    return (
      <div className="ask-block facts" data-testid="ask-capture">
        <h4>PayPal capture</h4>
        <dl>
          <dt>Capture</dt>
          <dd>
            <code>{c.captureId}</code>
          </dd>
          <dt>Status</dt>
          <dd>{c.status}</dd>
          <dt>Captured</dt>
          <dd className="tabular">
            {c.amount.value} {c.amount.currency}
          </dd>
          <dt>Read from</dt>
          <dd>
            {SOURCE_LABEL[c.source] ?? c.source}, {when(c.fetchedAt)}
          </dd>
        </dl>
      </div>
    );
  },
});

const EvidenceList = defineComponent({
  name: 'EvidenceList',
  description: DESCRIPTIONS.EvidenceList,
  props: evidenceListProps,
  component: function EvidenceListView({ props }) {
    const host = useHost();
    const wanted = new Set(props.evidenceRefs);
    const items = (host?.evidence ?? []).filter((e) => wanted.has(e.ref));
    if (items.length === 0) return null;
    return (
      <div className="ask-block" data-testid="ask-evidence">
        <h4>Evidence (redacted)</h4>
        <ul className="ask-evidence">
          {items.map((e) => (
            <li key={e.id}>
              <p className="small">
                <strong>{e.kind.replace(/_/g, ' ').toLowerCase()}</strong> · {when(e.admittedAt)}
                {e.cited ? ' · cited by the proposal' : ''}
              </p>
              <blockquote>{e.redactedText}</blockquote>
              <p className="small muted">
                <Digest value={e.digest} label="Evidence digest" />
              </p>
            </li>
          ))}
        </ul>
      </div>
    );
  },
});

const ProposalSummary = defineComponent({
  name: 'ProposalSummary',
  description: DESCRIPTIONS.ProposalSummary,
  props: proposalSummaryProps,
  component: function ProposalSummaryView({ props }) {
    const p = useHost()?.proposal;
    if (!p || p.ref !== props.proposalRef) return null;
    return (
      <div className="ask-block facts" data-testid="ask-proposal">
        <h4>
          Revision {p.revisionNo} <Status state={p.effectiveState} />
        </h4>
        <dl>
          <dt>Amount</dt>
          <dd className="tabular">{p.amountDisplay}</dd>
          <dt>Reason</dt>
          <dd>{REASONS[p.reasonCode] ?? p.reasonCode}</dd>
          <dt>Capture</dt>
          <dd>{p.captureId ? <code>{p.captureId}</code> : '—'}</dd>
          <dt>Note to payer</dt>
          <dd>{p.noteToPayer ?? 'None'}</dd>
          <dt>Cited evidence</dt>
          <dd>{p.evidenceCount}</dd>
          <dt>Written by</dt>
          <dd>{p.origin === 'AI' ? 'AI proposal, checked by code' : 'A person'}</dd>
          <dt>Policy</dt>
          <dd>{p.policyVersion}</dd>
        </dl>
        {props.showDigest ? (
          <p className="small">
            Revision digest <Digest value={p.revisionDigest} label="Revision digest" />
            {p.approval?.live ? (
              <>
                <br />
                Approval digest <Digest value={p.approval.approvalDigest} label="Approval digest" />
              </>
            ) : null}
          </p>
        ) : null}
      </div>
    );
  },
});

const ApprovalStatus = defineComponent({
  name: 'ApprovalStatus',
  description: DESCRIPTIONS.ApprovalStatus,
  props: approvalStatusProps,
  component: function ApprovalStatusView({ props }) {
    const host = useHost();
    const trigger = useTriggerAction();
    const p = host?.proposal;
    if (!host || !p || p.ref !== props.proposalRef) return null;
    const rule = host.readiness.checks.find((c) => c.name === 'approver_role');
    const cannot = p.requiredApproverRole === 'ADMIN' && host.viewerRole === 'APPROVER';
    return (
      <div className="ask-block" data-testid="ask-approval">
        <h4>
          Needs {p.requiredApproverRole === 'ADMIN' ? 'an ADMIN' : 'an APPROVER or ADMIN'}{' '}
          <Status state={p.effectiveState} />
        </h4>
        {rule ? <p>{rule.reason}</p> : null}
        <p className="small">
          {p.requestedAt ? `Approval requested ${when(p.requestedAt)}.` : 'Approval has not been requested.'}{' '}
          {p.approval
            ? `${p.approval.decision.toLowerCase()} ${when(p.approval.decidedAt)}${
                p.approval.revokedAt ? `, revoked ${when(p.approval.revokedAt)}` : ''
              }${p.approval.live ? `, valid until ${when(p.approval.expiresAt)}` : ''}.`
            : 'No decision yet.'}
        </p>
        <p className="small muted">
          You are signed in as {host.viewerRole}.{cannot ? ' You cannot approve this revision.' : ''}
        </p>
        {props.onOpen ? (
          <button
            type="button"
            className="secondary"
            onClick={() => trigger('OpenApproval', undefined, props.onOpen)}
          >
            Open the approval record
          </button>
        ) : null}
      </div>
    );
  },
});

const OperationTimeline = defineComponent({
  name: 'OperationTimeline',
  description: DESCRIPTIONS.OperationTimeline,
  props: operationTimelineProps,
  component: function OperationTimelineView({ props }) {
    const host = useHost();
    const trigger = useTriggerAction();
    const wanted = new Set(props.operationRefs);
    // Order comes from the host (oldest first), so a reordered list cannot hide the latest attempt.
    const ops = (host?.operations ?? []).filter((o) => wanted.has(o.ref));
    if (ops.length === 0) return null;
    return (
      <div className="ask-block" data-testid="ask-operations">
        <h4>Refund operations</h4>
        <ol className="timeline">
          {ops.map((o) => (
            <li key={o.id}>
              <Status state={o.state} />{' '}
              <span className="small">
                Created {when(o.createdAt)}, updated {when(o.updatedAt)}
                {o.refundId ? `, PayPal refund ${o.refundId}` : ''}
                {o.nextReconcileAt ? `, next check ${when(o.nextReconcileAt)}` : ''}
                {o.escalatedAt ? `, escalated ${when(o.escalatedAt)}` : ''}
                {o.forProposal ? '' : ' (earlier revision)'}
              </span>
            </li>
          ))}
        </ol>
        {props.onOpen ? (
          <button
            type="button"
            className="secondary"
            onClick={() => trigger('OpenOperation', undefined, props.onOpen)}
          >
            Open the operation timeline
          </button>
        ) : null}
      </div>
    );
  },
});

const Answer = defineComponent({
  name: 'Answer',
  description: DESCRIPTIONS.Answer,
  props: answerProps,
  component: function AnswerView({ props, renderNode }) {
    const title = titleText(props.titleKey) ?? 'Answer';
    return (
      <section className="ask-answer" aria-label={title}>
        <h3>{title}</h3>
        {renderNode(props.blocks)}
      </section>
    );
  },
});

export const askLibrary = createLibrary({
  root: 'Answer',
  components: [
    Answer,
    Notice,
    ReadinessChecklist,
    CaptureCard,
    EvidenceList,
    ProposalSummary,
    ApprovalStatus,
    OperationTimeline,
  ],
  actions: ASK_ACTIONS,
});
