import { ZodError } from 'zod';
import { AppError } from '../auth/actor';
import type { Queryable } from '../db/pool';
import { correlationId } from '../ids';
import { rootLogger } from '../observability/log';
import { appendAudit } from '../services/audit';

const SECURITY_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  setCookies: readonly string[] = [],
): Response {
  const h = new Headers({ ...SECURITY_HEADERS, ...headers });
  for (const c of setCookies) h.append('set-cookie', c);
  return new Response(
    JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    { status, headers: h },
  );
}

export interface StreamEvent {
  /** A fixed event name chosen by the server, never user text. */
  readonly event: string;
  readonly data: unknown;
}

/**
 * A server-sent-events response that pulls one event at a time from `events`, so a slow reader slows the
 * producer and a disconnect stops it. Data is JSON, which never contains a raw newline.
 */
export function eventStream(
  events: AsyncIterable<StreamEvent> | Iterable<StreamEvent>,
  headers: Record<string, string> = {},
): Response {
  const encoder = new TextEncoder();
  const it =
    Symbol.asyncIterator in events
      ? (events as AsyncIterable<StreamEvent>)[Symbol.asyncIterator]()
      : (events as Iterable<StreamEvent>)[Symbol.iterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await it.next();
        if (next.done) return controller.close();
        const { event, data } = next.value;
        if (!/^[a-z][a-z_]*$/.test(event)) throw new Error('invalid event name');
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() {
      await it.return?.();
    },
  });
  return new Response(body, {
    status: 200,
    headers: new Headers({
      ...SECURITY_HEADERS,
      'content-type': 'text/event-stream; charset=utf-8',
      'x-accel-buffering': 'no',
      ...headers,
    }),
  });
}

/** Maps errors to honest, non-leaking responses and persists security denials outside any rolled-back tx. */
export async function errorResponse(e: unknown, db: Queryable): Promise<Response> {
  if (e instanceof AppError) {
    if (e.denial) {
      await appendAudit(db, {
        tenantId: e.denial.tenantId,
        actorId: e.denial.actorId,
        eventType: 'ACCESS_DENIED',
        subjectType: e.denial.subjectType,
        subjectId: e.denial.subjectId,
        outcome: 'DENIED',
        details: { reason: e.denial.reason, status: e.status },
      }).catch(() => undefined);
    }
    return json(e.status, { error: { code: e.code, message: e.message, details: e.details } });
  }
  if (e instanceof ZodError) {
    return json(422, {
      error: {
        code: 'VALIDATION',
        message: 'Request failed validation',
        issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code })),
      },
    });
  }
  const pgCode = (e as { code?: string })?.code;
  if (pgCode === '23505')
    return json(409, { error: { code: 'CONFLICT', message: 'A conflicting record already exists' } });
  if (pgCode === '23514' || pgCode === '55000') {
    return json(409, {
      error: { code: 'INVARIANT', message: 'The request would violate a safety invariant' },
    });
  }
  const cid = correlationId();
  rootLogger.log('error', 'http.unhandled', {
    correlationId: cid,
    error: e instanceof Error ? e.message : String(e),
  });
  return json(500, { error: { code: 'INTERNAL', message: 'Internal error', correlationId: cid } });
}
