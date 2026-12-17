import { describe, expect, it } from 'vitest';
import type { ApprovalFacts } from '../../src/services/approvals';
import type { PublicSnapshot } from '../../src/services/captures';
import {
  CHECK_NAMES,
  refundReadiness,
  type OperationSummary,
  type ReadinessFacts,
} from '../../src/services/readiness';

const NOW = new Date('2026-12-17T12:00:00.000Z');
const LATER = '2026-12-17T13:00:00.000Z';
const EARLIER = '2026-12-17T11:00:00.000Z';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function snapshot(over: Partial<PublicSnapshot> = {}): PublicSnapshot {
  return {
    id: 'cap_1',
    caseId: 'case_1',
    captureId: 'CAPTURE1',
    status: 'COMPLETED',
    amount: { currency: 'USD', value: '100.00' },
    orderId: null,
    payeeMerchantId: null,
    source: 'CONTRACT_STUB',
    fetchedAt: EARLIER,
    fetchedBy: 'act_op',
    ...over,
  };
}

function approval(over: Partial<ApprovalFacts> = {}): ApprovalFacts {
  return {
    revisionId: 'rev_1',
    revisionNo: 1,
    caseId: 'case_1',
    state: 'APPROVED',
    effectiveState: 'APPROVED',
    revisionDigest: 'c'.repeat(64),
    capture: snapshot(),
    amount: { kind: 'EXACT', currency: 'USD', value: '40.00', display: '40.00 USD' },
    reason: { code: 'ITEM_NOT_RECEIVED', noteToPayer: null },
    evidenceDigests: [DIGEST_A],
    policyVersion: 'policy-v1',
    policy: {
      approvalTtlMinutes: 60,
      separationOfDuties: true,
      fullRefundRequiresConsent: true,
      adminRequiredAboveMinor: { USD: 5000 },
    },
    requiredApproverRole: 'APPROVER',
    origin: 'HUMAN',
    authoredBy: 'act_op',
    correctionReasons: [],
    request: { id: 'areq_1', requestedBy: 'act_op', requestedAt: EARLIER, note: null },
    approval: {
      id: 'apr_1',
      decision: 'APPROVED',
      approverId: 'act_ap',
      decidedAt: EARLIER,
      expiresAt: LATER,
      revokedAt: null,
      fullRefundAcknowledged: false,
      approvalDigest: 'd'.repeat(64),
      live: true,
    },
    ...over,
  };
}

function op(over: Partial<OperationSummary> = {}): OperationSummary {
  return { id: 'op_1', revisionId: 'rev_1', state: 'CONFIRMED', createdAt: EARLIER, ...over };
}

function facts(over: Partial<ReadinessFacts> = {}): ReadinessFacts {
  return {
    approval: approval(),
    snapshots: [snapshot()],
    evidence: [{ id: 'ev_1', digest: DIGEST_A }],
    operations: [],
    now: NOW,
    ...over,
  };
}

const check = (f: ReadinessFacts, name: (typeof CHECK_NAMES)[number]) => {
  const found = refundReadiness(f).checks.find((c) => c.name === name);
  if (!found) throw new Error(`missing check ${name}`);
  return found;
};

describe('refundReadiness', () => {
  it('always returns the six named checks in a fixed order, each with a reason', () => {
    const r = refundReadiness(facts());
    expect(r.checks.map((c) => c.name)).toEqual([...CHECK_NAMES]);
    for (const c of r.checks) {
      expect(['pass', 'fail', 'unknown']).toContain(c.status);
      expect(c.reason.length).toBeGreaterThan(0);
    }
  });

  it('is READY only when every check passes', () => {
    const r = refundReadiness(facts());
    expect(r.checks.every((c) => c.status === 'pass')).toBe(true);
    expect(r.verdict).toBe('READY');
  });

  it('is BLOCKED when any check fails, and NOT_YET when nothing fails but something is unknown', () => {
    expect(refundReadiness(facts({ evidence: [] })).verdict).toBe('BLOCKED');
    expect(refundReadiness(facts({ approval: null })).verdict).toBe('BLOCKED');
    const partly = facts({ approval: approval({ capture: snapshot({ status: 'PARTIALLY_REFUNDED' }) }) });
    expect(refundReadiness(partly).verdict).toBe('NOT_YET');
  });

  it('does not mutate its input', () => {
    const f = facts({ operations: [op({ state: 'RECONCILING' })] });
    const before = JSON.stringify(f);
    refundReadiness(f);
    expect(JSON.stringify(f)).toBe(before);
  });

  describe('capture status', () => {
    it('fails with no capture snapshot', () => {
      const c = check(facts({ approval: null, snapshots: [] }), 'capture_status');
      expect(c.status).toBe('fail');
      expect(c.reason).toMatch(/no capture/i);
    });

    it('passes for COMPLETED and PARTIALLY_REFUNDED, fails for anything else', () => {
      expect(check(facts(), 'capture_status').status).toBe('pass');
      const partly = snapshot({ status: 'PARTIALLY_REFUNDED' });
      expect(check(facts({ approval: approval({ capture: partly }) }), 'capture_status').status).toBe('pass');
      const refunded = snapshot({ status: 'REFUNDED' });
      const c = check(facts({ approval: approval({ capture: refunded }) }), 'capture_status');
      expect(c.status).toBe('fail');
      expect(c.reason).toContain('REFUNDED');
    });

    it('uses the snapshot the revision is bound to, not a newer one', () => {
      const newer = snapshot({ id: 'cap_2', status: 'REFUNDED', fetchedAt: LATER });
      const c = check(facts({ snapshots: [newer, snapshot()] }), 'capture_status');
      expect(c.status).toBe('pass');
    });

    it('uses the newest snapshot when there is no proposal yet', () => {
      const newer = snapshot({ id: 'cap_2', status: 'REFUNDED', fetchedAt: LATER });
      const c = check(facts({ approval: null, snapshots: [newer, snapshot()] }), 'capture_status');
      expect(c.status).toBe('fail');
    });
  });

  describe('amount within capture', () => {
    it('is unknown without a proposal', () => {
      expect(check(facts({ approval: null }), 'amount_within_capture').status).toBe('unknown');
    });

    it('passes at or below the captured amount and fails above it, exactly in minor units', () => {
      const at = approval({ amount: { kind: 'EXACT', currency: 'USD', value: '100.00', display: '' } });
      expect(check(facts({ approval: at }), 'amount_within_capture').status).toBe('pass');
      const above = approval({ amount: { kind: 'EXACT', currency: 'USD', value: '100.01', display: '' } });
      const c = check(facts({ approval: above }), 'amount_within_capture');
      expect(c.status).toBe('fail');
      expect(c.reason).toContain('100.01');
      expect(c.reason).toContain('100.00');
    });

    it('fails when the currencies differ', () => {
      const eur = approval({ amount: { kind: 'EXACT', currency: 'EUR', value: '1.00', display: '' } });
      expect(check(facts({ approval: eur }), 'amount_within_capture').status).toBe('fail');
    });

    it('passes a FULL refund, which never exceeds the capture', () => {
      const full = approval({
        amount: { kind: 'FULL', currency: 'USD', captureAmount: '100.00', display: '' },
      });
      expect(check(facts({ approval: full }), 'amount_within_capture').status).toBe('pass');
    });

    it('is unknown on a partly refunded capture, because only PayPal knows what is left', () => {
      const partly = approval({ capture: snapshot({ status: 'PARTIALLY_REFUNDED' }) });
      const c = check(facts({ approval: partly }), 'amount_within_capture');
      expect(c.status).toBe('unknown');
    });

    it('is unknown when the proposal has no capture to compare against', () => {
      const c = check(
        facts({ approval: approval({ capture: null }), snapshots: [] }),
        'amount_within_capture',
      );
      expect(c.status).toBe('unknown');
    });
  });

  describe('evidence present', () => {
    it('fails with no evidence', () => {
      expect(check(facts({ evidence: [] }), 'evidence_present').status).toBe('fail');
    });

    it('fails when the proposal cites evidence that is not on the case', () => {
      const cites = approval({ evidenceDigests: [DIGEST_A, DIGEST_B] });
      const c = check(facts({ approval: cites }), 'evidence_present');
      expect(c.status).toBe('fail');
      expect(c.reason).toMatch(/not on this case/i);
    });

    it('passes when every cited digest is admitted, or when evidence exists and nothing is proposed', () => {
      expect(check(facts(), 'evidence_present').status).toBe('pass');
      expect(check(facts({ approval: null }), 'evidence_present').status).toBe('pass');
    });
  });

  describe('revision approved and not expired', () => {
    it('fails without a proposal', () => {
      expect(check(facts({ approval: null }), 'revision_approved').status).toBe('fail');
    });

    it('passes only for a live approval that has not reached its expiry', () => {
      expect(check(facts(), 'revision_approved').status).toBe('pass');
      const lapsedClock = facts({ now: new Date(LATER) });
      expect(check(lapsedClock, 'revision_approved').status).toBe('fail');
    });

    it('fails and names the state for DRAFT, REVIEWABLE, REJECTED and EXPIRED revisions', () => {
      for (const state of ['DRAFT', 'REVIEWABLE', 'REJECTED', 'EXPIRED']) {
        const c = check(
          facts({ approval: approval({ state, effectiveState: state, approval: null }) }),
          'revision_approved',
        );
        expect(c.status).toBe('fail');
        expect(c.reason.toUpperCase()).toContain(state);
      }
    });

    it('fails an APPROVED revision whose approval was revoked', () => {
      const revoked = approval({
        effectiveState: 'EXPIRED',
        approval: { ...approval().approval!, revokedAt: EARLIER, live: false },
      });
      expect(check(facts({ approval: revoked }), 'revision_approved').status).toBe('fail');
    });
  });

  describe('approver role', () => {
    it('is unknown without a proposal', () => {
      expect(check(facts({ approval: null }), 'approver_role').status).toBe('unknown');
    });

    it('passes a live approval and names the role the policy required', () => {
      const admin = approval({ requiredApproverRole: 'ADMIN' });
      const c = check(facts({ approval: admin }), 'approver_role');
      expect(c.status).toBe('pass');
      expect(c.reason).toContain('ADMIN');
    });

    it('explains the admin rule from the policy limit while the approval is pending', () => {
      const pending = approval({
        state: 'REVIEWABLE',
        effectiveState: 'REVIEWABLE',
        approval: null,
        requiredApproverRole: 'ADMIN',
        amount: { kind: 'EXACT', currency: 'USD', value: '80.00', display: '' },
      });
      const c = check(facts({ approval: pending }), 'approver_role');
      expect(c.status).toBe('unknown');
      expect(c.reason).toContain('ADMIN');
      expect(c.reason).toContain('50.00 USD');
    });

    it('says an unlisted currency always needs an ADMIN', () => {
      const jpy = approval({
        approval: null,
        state: 'REVIEWABLE',
        effectiveState: 'REVIEWABLE',
        requiredApproverRole: 'ADMIN',
        amount: { kind: 'EXACT', currency: 'JPY', value: '100', display: '' },
      });
      expect(check(facts({ approval: jpy }), 'approver_role').reason).toMatch(/no limit for JPY/);
    });
  });

  describe('operation state', () => {
    it('passes when nothing has been sent', () => {
      expect(check(facts(), 'operation_state').status).toBe('pass');
    });

    it('fails when this revision already has an operation, whatever its state', () => {
      for (const state of [
        'READY',
        'SUBMITTING',
        'OUTCOME_UNKNOWN',
        'RECONCILING',
        'EXHAUSTED',
        'CONFIRMED',
      ]) {
        const c = check(facts({ operations: [op({ state })] }), 'operation_state');
        expect(c.status).toBe('fail');
        expect(c.reason).toContain(state);
      }
    });

    it('fails when an earlier operation on the case may still have moved money', () => {
      const prior = op({ id: 'op_0', revisionId: 'rev_0', state: 'OUTCOME_UNKNOWN' });
      expect(check(facts({ operations: [prior] }), 'operation_state').status).toBe('fail');
    });

    it('passes when every earlier operation provably did not move money', () => {
      const prior = [
        op({ id: 'op_0', revisionId: 'rev_0', state: 'PROVIDER_TERMINAL_NOT_APPLIED' }),
        op({ id: 'op_00', revisionId: 'rev_00', state: 'CANCELLED_BEFORE_DISPATCH' }),
      ];
      expect(check(facts({ operations: prior }), 'operation_state').status).toBe('pass');
    });
  });
});
