/**
 * The Ask panel's layout model: one OpenAI-compatible chat completion (Thesys by default), bounded in time and
 * size, with no tools and no retries. It receives the system prompt and a user message of refs and states,
 * and returns raw text that the caller validates. Like every module in src/ai, it cannot reach the database,
 * approvals, the outbox, the worker or PayPal (enforced by lint).
 */
export type AskModel = (system: string, user: string) => Promise<string>;

export interface AskModelOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  /** Injected in tests; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
}

/** Largest provider response read, in characters. A valid program is far smaller. */
export const MAX_RESPONSE_CHARS = 96_000;

export class AskModelError extends Error {
  override readonly name = 'AskModelError';
}

export function createAskModel(options: AskModelOptions): AskModel {
  const doFetch = options.fetchImpl ?? fetch;
  return async (system, user) => {
    const response = await doFetch(`${options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
      body: JSON.stringify({
        model: options.model,
        stream: false,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) throw new AskModelError(`provider status ${response.status}`);
    if (Number(response.headers.get('content-length') ?? '0') > MAX_RESPONSE_CHARS) {
      throw new AskModelError('provider response too large');
    }
    const raw = await response.text();
    if (raw.length > MAX_RESPONSE_CHARS) throw new AskModelError('provider response too large');
    let body: { choices?: { message?: { content?: unknown } }[] };
    try {
      body = JSON.parse(raw);
    } catch {
      throw new AskModelError('provider returned unreadable JSON');
    }
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new AskModelError('provider returned no program');
    return content;
  };
}
