import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError, forbidden, unauthenticated, type Actor } from '../auth/actor';
import { DEVICE_COOKIE, DEVICE_COOKIE_MAX_AGE_SEC, mintDevice, verifyDevice } from '../auth/device';
import { verifyPassword } from '../auth/password';
import { createSession, resolveSession, revokeSession, type ResolvedSession } from '../auth/sessions';
import { appendAudit } from '../services/audit';
import { caseAuditTrail, createCase, getCaseForActor, listCases } from '../services/cases';
import { admitEvidence, listEvidence } from '../services/evidence';
import { reserveHit } from '../services/rate-limit';
import {
  approvalFacts,
  decideRevision,
  expireLapsedApprovals,
  listPendingApprovals,
  revokeApproval,
  submitForApproval,
} from '../services/approvals';
import { fetchCaptureSnapshot, listSnapshots } from '../services/captures';
import {
  escalateOperation,
  getOperation,
  listOperations,
  requestExecution,
  resumeReconciliation,
} from '../services/execution';
import { authorRevision, generateProposal, listCitations, listInvocations } from '../services/proposals';
import { askCase } from '../services/ask';
import { healthDetail, liveness } from '../services/health';
import { listRevisions } from '../services/revisions';
import type { ApiContext } from './context';
import { errorResponse, eventStream, json, type StreamEvent } from './respond';

export const SESSION_COOKIE = 'rp_session';
const MAX_BODY_BYTES = 128 * 1024;

export interface RequestState {
  req: Request;
  ctx: ApiContext;
  params: Record<string, string>;
  session: ResolvedSession | null;
}

export type RouteHandler = (s: RequestState & { actor: Actor; body: unknown }) => Promise<Response>;

interface Route {
  method: 'GET' | 'POST';
  pattern: RegExp;
  keys: string[];
  auth: boolean;
  handler: RouteHandler;
}

const routes: Route[] = [];

/** Registers a route. `:name` segments become params. Exported so later modules add their endpoints. */
export function route(
  method: Route['method'],
  path: string,
  handler: RouteHandler,
  opts: { auth?: boolean } = {},
) {
  const keys: string[] = [];
  const pattern = new RegExp(
    `^${path.replace(/:([a-zA-Z]+)/g, (_m, k: string) => {
      keys.push(k);
      return '([A-Za-z0-9_-]{1,80})';
    })}$`,
  );
  routes.push({ method, pattern, keys, auth: opts.auth ?? true, handler });
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

function sessionCookie(ctx: ApiContext, token: string, maxAgeSec: number) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${ctx.config.secureCookies ? '; Secure' : ''}`;
}

function deviceCookie(ctx: ApiContext, value: string) {
  return `${DEVICE_COOKIE}=${value}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_COOKIE_MAX_AGE_SEC}${ctx.config.secureCookies ? '; Secure' : ''}`;
}

async function readBody(req: Request): Promise<unknown> {
  if (req.method === 'GET') return undefined;
  const tooLarge = () => new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
  // Content-Length is only a hint: it may be absent or lie. Count bytes as they stream and stop pulling at the cap.
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  const type = req.headers.get('content-type') ?? '';
  if (type.startsWith('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError(400, 'BAD_JSON', 'Request body is not valid JSON');
    }
  }
  throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json');
}

/** Builds the API request handler. Every mutation requires same-origin + the session's CSRF token. */
export function createApi(ctx: ApiContext): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    try {
      const url = new URL(req.url);
      const match = routes
        .filter((r) => r.method === req.method)
        .map((r) => ({ r, m: r.pattern.exec(url.pathname) }))
        .find((x) => x.m);
      if (!match) {
        const anyMethod = routes.some((r) => r.pattern.test(url.pathname));
        throw new AppError(
          anyMethod ? 405 : 404,
          anyMethod ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND',
          'No such endpoint',
        );
      }
      const params = Object.fromEntries(match.r.keys.map((k, i) => [k, match.m![i + 1]!]));
      if (req.method !== 'GET') {
        const origin = req.headers.get('origin');
        if (!origin || origin !== ctx.config.appOrigin) throw forbidden('Cross-origin request refused');
      }
      const session = await resolveSession(ctx.pool, readCookie(req, SESSION_COOKIE));
      if (match.r.auth) {
        if (!session) throw unauthenticated();
        if (req.method !== 'GET') {
          const token = req.headers.get('x-csrf-token') ?? '';
          if (!token || !safeEqual(token, session.csrfToken))
            throw forbidden('Missing or invalid CSRF token');
        }
      }
      const body = await readBody(req);
      return await match.r.handler({ req, ctx, params, session, actor: session?.actor as Actor, body });
    } catch (e) {
      return errorResponse(e, ctx.pool);
    }
  };
}

// ------------------------------------------------------------------------------------------------ auth

const LoginInput = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(256),
});
const LOGIN_WINDOW_MS = 15 * 60_000;

route(
  'POST',
  '/api/auth/login',
  async ({ ctx, body, req }) => {
    const v = LoginInput.parse(body);
    const r = await ctx.pool.query('select * from actors where email = $1 and not disabled', [v.email]);
    const row = r.rows[0];
    // A valid device cookie for this account gets its own failure bucket; everyone else shares the account's
    // untrusted bucket, so a remote guesser can exhaust only that one (L1). See src/auth/device.ts.
    const device = verifyDevice(ctx.cipher, readCookie(req, DEVICE_COOKIE), row?.id);
    const key = device ? `login-fail:device:${device.accountId}:${device.nonce}` : `login-fail:${v.email}`;
    // Reserve a failure slot atomically BEFORE checking the password; give it back only on success.
    const release = await reserveHit(
      ctx.pool,
      key,
      ctx.config.loginRateLimit,
      LOGIN_WINDOW_MS,
      'sign-in attempts',
    );
    const ok = await verifyPassword(v.password, row?.password_hash ?? null);
    if (ok && row) await release();
    if (!row || !ok) {
      await appendAudit(ctx.pool, {
        tenantId: row?.tenant_id ?? null,
        actorId: row?.id ?? null,
        eventType: 'AUTH_LOGIN',
        subjectType: 'actor',
        subjectId: row?.id ?? 'unknown',
        outcome: 'DENIED',
        details: { reason: 'invalid credentials' },
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    const s = await createSession(ctx.pool, row.id, ctx.config.sessionTtlMs);
    await appendAudit(ctx.pool, {
      tenantId: row.tenant_id,
      actorId: row.id,
      eventType: 'AUTH_LOGIN',
      subjectType: 'actor',
      subjectId: row.id,
    });
    return json(
      200,
      {
        actor: {
          id: row.id,
          tenantId: row.tenant_id,
          role: row.role,
          email: row.email,
          displayName: row.display_name,
          seeded: row.seeded,
        },
        csrfToken: s.csrfToken,
        expiresAt: s.expiresAt.toISOString(),
      },
      {},
      [
        sessionCookie(ctx, s.token, Math.floor(ctx.config.sessionTtlMs / 1000)),
        deviceCookie(ctx, (device ?? mintDevice(ctx.cipher, row.id)).value),
      ],
    );
  },
  { auth: false },
);

route('POST', '/api/auth/logout', async ({ ctx, session }) => {
  await revokeSession(ctx.pool, session!.tokenHash);
  return json(200, { ok: true }, {}, [sessionCookie(ctx, '', 0)]);
});

route('GET', '/api/session', async ({ session }) =>
  json(200, { actor: session!.actor, csrfToken: session!.csrfToken }),
);

// ------------------------------------------------------------------------------------------------ cases

route('GET', '/api/cases', async ({ ctx, actor }) => json(200, { cases: await listCases(ctx.pool, actor) }));

route('POST', '/api/cases', async ({ ctx, actor, body }) =>
  json(201, { case: await createCase(ctx.pool, actor, body) }),
);

route('GET', '/api/cases/:caseId', async ({ ctx, actor, params }) => {
  await expireLapsedApprovals(ctx.pool, actor.tenantId);
  const kase = await getCaseForActor(ctx.pool, actor, params.caseId!);
  const [evidence, revisions] = await Promise.all([
    listEvidence(ctx.pool, actor, kase.id),
    listRevisions(ctx.pool, actor, kase.id),
  ]);
  const [snapshots, invocations, citations, operations] = await Promise.all([
    listSnapshots(ctx.pool, actor, kase.id),
    listInvocations(ctx.pool, actor, kase.id),
    listCitations(ctx.pool, actor, kase.id),
    listOperations(ctx.pool, actor, kase.id),
  ]);
  return json(200, {
    case: kase,
    evidence,
    revisions: revisions.map(({ content: _c, ...r }) => r),
    snapshots,
    invocations,
    citations,
    operations,
    capabilities: {
      paypal: ctx.paypal ? ctx.paypal.label : null,
      model: ctx.model ? { provider: ctx.model.provider, model: ctx.model.model } : null,
      captureSource: ctx.captures?.label ?? null,
    },
  });
});

const proposalDeps = (ctx: ApiContext) => ({
  pool: ctx.pool,
  model: ctx.model ?? null,
  policyVersion: ctx.config.policyVersion ?? 'policy-v1',
  modelDeadlineMs: ctx.config.modelDeadlineMs ?? 90_000,
});

route('POST', '/api/cases/:caseId/captures', async ({ ctx, actor, params, body }) =>
  json(201, {
    snapshot: await fetchCaptureSnapshot(ctx.pool, ctx.captures ?? null, actor, params.caseId!, body),
  }),
);

route('POST', '/api/cases/:caseId/proposals', async ({ ctx, actor, params, body }) => {
  const r = await generateProposal(proposalDeps(ctx), actor, params.caseId!, body);
  return json(r.revision ? 201 : 200, {
    invocation: r.invocation,
    revision: r.revision ? (({ content: _c, ...x }) => x)(r.revision) : null,
  });
});

route('POST', '/api/cases/:caseId/revisions', async ({ ctx, actor, params, body }) => {
  const { content: _c, ...revision } = await authorRevision(proposalDeps(ctx), actor, params.caseId!, body);
  return json(201, { revision });
});

route('POST', '/api/cases/:caseId/evidence', async ({ ctx, actor, params, body }) => {
  const { created, ...evidence } = await admitEvidence(ctx.pool, ctx.cipher, actor, params.caseId!, body);
  return json(created ? 201 : 200, { evidence });
});

// ------------------------------------------------------------------------------------------------ ask

const ASK_LIMIT = 30;
const ASK_WINDOW_MS = 10 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ask a question about one case and stream back an OpenUI program, one statement per event, after the whole
 * program has been validated. Read-only for every role: the answer can only navigate to existing pages.
 */
route('POST', '/api/cases/:caseId/ask', async ({ ctx, actor, params, body }) => {
  await reserveHit(ctx.pool, `ask:${actor.id}`, ASK_LIMIT, ASK_WINDOW_MS, 'questions');
  await expireLapsedApprovals(ctx.pool, actor.tenantId);
  const answer = await askCase({ pool: ctx.pool, model: ctx.ask ?? null }, actor, params.caseId!, body);
  const pace = ctx.config.askPaceMs ?? 0;
  async function* events(): AsyncGenerator<StreamEvent> {
    const outcome = { mode: answer.mode, reason: answer.reason ?? null, intent: answer.intent };
    yield { event: 'facts', data: { factsDigest: answer.factsDigest, host: answer.host, ...outcome } };
    const lines = answer.program.split('\n').filter((l) => l.trim() !== '');
    for (const [i, line] of lines.entries()) {
      if (i > 0 && pace > 0) await sleep(pace);
      yield { event: 'program', data: { line } };
    }
    yield { event: 'done', data: outcome };
  }
  return eventStream(events(), {
    'x-mode': answer.mode,
    'x-facts-digest': answer.factsDigest,
    ...(answer.reason ? { 'x-fallback-reason': answer.reason } : {}),
  });
});

route('GET', '/api/cases/:caseId/audit', async ({ ctx, actor, params }) =>
  json(200, await caseAuditTrail(ctx.pool, actor, params.caseId!)),
);

// ------------------------------------------------------------------------------------------------ approvals

route('GET', '/api/approvals', async ({ ctx, actor }) => {
  await expireLapsedApprovals(ctx.pool, actor.tenantId);
  return json(200, { pending: await listPendingApprovals(ctx.pool, actor) });
});

route('GET', '/api/revisions/:revisionId/approval', async ({ ctx, actor, params }) =>
  json(200, { facts: await approvalFacts(ctx.pool, actor, params.revisionId!) }),
);

route('POST', '/api/revisions/:revisionId/submit', async ({ ctx, actor, params, body }) =>
  json(200, { facts: await submitForApproval(ctx.pool, actor, params.revisionId!, body) }),
);

route('POST', '/api/revisions/:revisionId/decision', async ({ ctx, actor, params, body }) =>
  json(200, { facts: await decideRevision(ctx.pool, actor, params.revisionId!, body) }),
);

route('POST', '/api/approvals/:approvalId/revoke', async ({ ctx, actor, params, body }) =>
  json(200, { facts: await revokeApproval(ctx.pool, actor, params.approvalId!, body) }),
);

// ------------------------------------------------------------------------------------------------ execution

const executionDeps = (ctx: ApiContext) => ({
  pool: ctx.pool,
  paypal: ctx.paypal ?? null,
  reconcileDeadlineMs: 24 * 3_600_000,
});

route('POST', '/api/revisions/:revisionId/execute', async ({ ctx, actor, params }) => {
  const r = await requestExecution(executionDeps(ctx), actor, params.revisionId!);
  return json(r.created ? 201 : 200, r);
});

route('GET', '/api/operations/:operationId', async ({ ctx, actor, params }) =>
  json(200, { operation: await getOperation(ctx.pool, actor, params.operationId!) }),
);

route('POST', '/api/operations/:operationId/reconcile', async ({ ctx, actor, params }) =>
  json(200, await resumeReconciliation(ctx.pool, actor, params.operationId!)),
);

route('POST', '/api/operations/:operationId/escalate', async ({ ctx, actor, params, body }) =>
  json(200, await escalateOperation(ctx.pool, actor, params.operationId!, body)),
);

// ------------------------------------------------------------------------------------------------ health

route('GET', '/api/health', async ({ ctx }) => json(200, await liveness(ctx.pool)), { auth: false });

route('GET', '/api/health/detail', async ({ ctx, actor }) =>
  json(200, {
    health: await healthDetail(ctx.pool, actor, {
      model: ctx.model ? { provider: ctx.model.provider, model: ctx.model.model } : null,
      captureSource: ctx.captures?.label ?? null,
      paypal: ctx.paypal ? ctx.paypal.label : null,
    }),
  }),
);
