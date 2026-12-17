'use client';

/** Thin client for the RefundProof control API. Every state the UI shows comes from these durable records. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class OfflineError extends Error {
  constructor() {
    super('The console cannot reach the server. Check your connection; nothing was changed.');
  }
}

let csrf = '';
export const setCsrf = (t: string) => {
  csrf = t;
};

export async function api<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' && csrf ? { 'x-csrf-token': csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new OfflineError();
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(res.status, 'BAD_RESPONSE', 'The server returned an unreadable response.');
  }
  if (!res.ok) {
    const e = (json.error ?? {}) as { code?: string; message?: string; details?: unknown };
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/api/auth/')) {
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError(
      res.status,
      e.code ?? 'ERROR',
      e.message ?? `Request failed (${res.status})`,
      e.details,
    );
  }
  return json as T;
}

/** One server-sent event from a streaming endpoint. */
export interface StreamEvent {
  event: string;
  data: unknown;
}

function parseEventBlock(block: string): StreamEvent | null {
  const event = /^event: (.+)$/m.exec(block)?.[1];
  const data = /^data: (.+)$/m.exec(block)?.[1];
  if (!event || data === undefined) return null;
  try {
    return { event, data: JSON.parse(data) };
  } catch {
    throw new ApiError(200, 'BAD_RESPONSE', 'The server returned an unreadable response.');
  }
}

/**
 * POST with the same session, CSRF and error rules as api(), then yield the server-sent events of a
 * successful text/event-stream response as they arrive.
 */
export async function* postStream(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...(csrf ? { 'x-csrf-token': csrf } : {}) },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
  } catch {
    if (signal?.aborted) return;
    throw new OfflineError();
  }
  if (!res.ok || !res.body) {
    let e: { code?: string; message?: string; details?: unknown } = {};
    try {
      e = ((await res.json()) as { error?: typeof e }).error ?? {};
    } catch {
      // The status alone explains the failure.
    }
    if (res.status === 401 && typeof window !== 'undefined') {
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
    throw new ApiError(
      res.status,
      e.code ?? 'ERROR',
      e.message ?? `Request failed (${res.status})`,
      e.details,
    );
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const parsed = parseEventBlock(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (parsed) yield parsed;
      }
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

export const errorText = (e: unknown) =>
  e instanceof ApiError || e instanceof OfflineError || e instanceof Error
    ? e.message
    : 'Something went wrong.';
