import type { Readiness } from '../services/readiness';

/*
 * What the browser needs to render an Ask answer. The server builds it from the same service calls the case
 * page uses; generated programs carry only the short refs below, and components look every figure up here.
 * Evidence carries its redacted text only. This module holds types alone, so the browser bundle may import it.
 */

export interface HostCapture {
  readonly ref: string;
  readonly captureId: string;
  readonly status: string;
  readonly amount: { readonly currency: string; readonly value: string };
  readonly source: string;
  readonly fetchedAt: string;
}

export interface HostEvidence {
  readonly ref: string;
  readonly id: string;
  readonly kind: string;
  readonly digest: string;
  readonly redactedText: string;
  readonly originalBytes: number;
  readonly admittedAt: string;
  /** True when the proposal in focus cites this item's digest. */
  readonly cited: boolean;
}

export interface HostProposal {
  readonly ref: string;
  readonly revisionId: string;
  readonly revisionNo: number;
  readonly state: string;
  readonly effectiveState: string;
  readonly revisionDigest: string;
  readonly amountDisplay: string;
  readonly amountKind: 'EXACT' | 'FULL';
  readonly captureId: string | null;
  readonly reasonCode: string;
  readonly noteToPayer: string | null;
  readonly evidenceCount: number;
  readonly origin: string;
  readonly policyVersion: string;
  readonly requiredApproverRole: 'APPROVER' | 'ADMIN';
  readonly correctionReasons: readonly string[];
  readonly requestedAt: string | null;
  readonly approval: {
    readonly decision: string;
    readonly decidedAt: string;
    readonly expiresAt: string;
    readonly revokedAt: string | null;
    readonly live: boolean;
    readonly approvalDigest: string;
  } | null;
}

export interface HostOperation {
  readonly ref: string;
  readonly id: string;
  readonly revisionId: string;
  readonly state: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly refundId: string | null;
  readonly nextReconcileAt: string | null;
  readonly escalatedAt: string | null;
  /** True when this operation belongs to the proposal in focus. */
  readonly forProposal: boolean;
}

export interface AskHostData {
  readonly caseId: string;
  readonly viewerRole: 'OPERATOR' | 'APPROVER' | 'ADMIN';
  readonly capture: HostCapture | null;
  readonly evidence: readonly HostEvidence[];
  readonly proposal: HostProposal | null;
  /** Oldest first. */
  readonly operations: readonly HostOperation[];
  readonly readiness: Readiness;
}

export type AskMode = 'live' | 'replay';
export type FallbackReason = 'no_key' | 'provider_unavailable' | 'invalid_output';
