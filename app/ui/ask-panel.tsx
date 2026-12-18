'use client';

import { Renderer, type ActionEvent } from '@openuidev/react-lang';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AskHostData, AskMode, FallbackReason } from '../../src/openui/host-data';
import { errorText, postStream } from './api';
import { Icon } from './components';
import { AskViewContext, askLibrary } from './refund-library';

/*
 * Ask about this case. The server answers with an OpenUI program, checked before it is sent, plus the case
 * facts every component reads. The answer can only explain and open pages that already exist: approving,
 * requesting, sending and retrying a refund stay in the Refund workflow below.
 */

const SUGGESTED = [
  'Can I refund this?',
  'Why does this need an admin?',
  'What happened to the last attempt?',
  'Show me exactly what was approved',
] as const;
const MAX_QUESTION = 500;

const REASON_TEXT: Record<FallbackReason, string> = {
  no_key: 'No model key is set on this server.',
  provider_unavailable: 'The model service did not answer in time.',
  invalid_output: 'The model’s layout failed the checks, so it was not shown.',
};

interface Answer {
  readonly question: string;
  readonly host: AskHostData | null;
  readonly factsDigest: string | null;
  readonly mode: AskMode | null;
  readonly reason: FallbackReason | null;
  readonly program: string;
  readonly streaming: boolean;
}

interface FactsEvent {
  factsDigest: string;
  host: AskHostData;
  mode: AskMode;
  reason: FallbackReason | null;
}

const startAnswer = (question: string): Answer => ({
  question,
  host: null,
  factsDigest: null,
  mode: null,
  reason: null,
  program: '',
  streaming: true,
});

function applyEvent(a: Answer, event: string, data: unknown): Answer {
  if (event === 'facts') {
    const f = data as FactsEvent;
    return { ...a, host: f.host, factsDigest: f.factsDigest, mode: f.mode, reason: f.reason };
  }
  if (event === 'program') {
    const line = String((data as { line: unknown }).line);
    return { ...a, program: a.program ? `${a.program}\n${line}` : line };
  }
  if (event === 'done') return { ...a, streaming: false };
  return a;
}

/** The page an action opens, or null when its ref is not one this answer offered. */
function actionTarget(event: ActionEvent, host: AskHostData): string | null {
  const params = event.params ?? {};
  if (event.type === 'OpenApproval' && host.proposal && params.proposalRef === host.proposal.ref) {
    return `/approvals/${encodeURIComponent(host.proposal.revisionId)}`;
  }
  if (event.type === 'OpenOperation') {
    const op = host.operations.find((o) => o.ref === params.operationRef);
    if (op) return `/operations/${encodeURIComponent(op.id)}`;
  }
  return null;
}

function ModeBadge({ answer }: { answer: Answer }) {
  if (!answer.mode) return null;
  const live = answer.mode === 'live';
  return (
    <div className="ask-mode" data-testid="ask-mode" data-mode={answer.mode}>
      <span className={`status ${live ? 'ok' : 'neutral'}`}>
        {live ? 'Layout generated live' : 'Replay layout (built by code)'}
      </span>
      {!live && answer.reason && <span className="small muted">{REASON_TEXT[answer.reason]}</span>}
      <span className="small muted">Every figure comes from this console’s case records.</span>
    </div>
  );
}

export function AskPanel({ caseId }: { caseId: string }) {
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<AbortController | null>(null);

  useEffect(() => () => current.current?.abort(), []);

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setError(null);
    setAnswer(startAnswer(q));
    try {
      const path = `/api/cases/${encodeURIComponent(caseId)}/ask`;
      let finished = false;
      for await (const e of postStream(path, { question: q }, controller.signal)) {
        if (controller.signal.aborted) return;
        if (e.event === 'done') finished = true;
        setAnswer((a) => (a ? applyEvent(a, e.event, e.data) : a));
      }
      if (!finished && !controller.signal.aborted) {
        setAnswer((a) => (a ? { ...a, host: null, program: '' } : a));
        setError('The answer was cut off before it finished. Ask again.');
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        // A failed stream is as incomplete as a cut-off one: never render or show a partial program.
        setAnswer((a) => (a && a.streaming ? { ...a, host: null, program: '' } : a));
        setError(errorText(e));
      }
    } finally {
      if (!controller.signal.aborted) setAnswer((a) => (a ? { ...a, streaming: false } : a));
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  const onAction = (event: ActionEvent) => {
    const target = answer?.host ? actionTarget(event, answer.host) : null;
    if (target) router.push(target);
  };

  const streaming = answer?.streaming ?? false;
  return (
    <section className="ask-panel" aria-labelledby="ask-title" data-testid="ask-panel">
      <div className="ask-head">
        <h2 id="ask-title">Ask about this case</h2>
        <p className="small muted">
          Answers explain this case and can open its approval or operation pages. They never approve, request,
          send or retry a refund.
        </p>
      </div>
      <form className="ask-form" onSubmit={onSubmit}>
        <label htmlFor="ask-question" className="sr-only">
          Your question
        </label>
        <input
          id="ask-question"
          name="question"
          value={question}
          maxLength={MAX_QUESTION}
          placeholder="Ask a question about this refund"
          autoComplete="off"
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button type="submit" disabled={streaming || !question.trim()}>
          Ask
        </button>
      </form>
      <div className="ask-suggestions" role="group" aria-label="Suggested questions">
        {SUGGESTED.map((s) => (
          <button
            key={s}
            type="button"
            className="secondary"
            disabled={streaming}
            onClick={() => {
              setQuestion(s);
              void ask(s);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <div aria-live="polite" className="sr-only">
        {streaming ? 'Building the answer.' : answer && !error ? `Answer ready for: ${answer.question}` : ''}
      </div>
      {error && (
        <div className="banner bad" role="alert">
          <Icon name="alert" />
          <span>{error}</span>
        </div>
      )}
      {answer && (
        <div className="ask-result" aria-busy={streaming} data-testid="ask-result">
          <p className="small">
            <strong>Question:</strong> {answer.question}
          </p>
          <ModeBadge answer={answer} />
          <AskViewContext.Provider
            value={{ host: answer.host, noteAuthor: answer.mode === 'live' ? 'model' : 'code' }}
          >
            {answer.host && answer.program && (
              <Renderer
                response={answer.program}
                library={askLibrary}
                isStreaming={streaming}
                onAction={onAction}
              />
            )}
          </AskViewContext.Provider>
          {answer.program && !streaming && (
            <details className="ask-source">
              <summary>View OpenUI Lang</summary>
              <pre>
                <code>{answer.program}</code>
              </pre>
              {answer.factsDigest && <p className="small muted mono">Facts digest {answer.factsDigest}</p>}
            </details>
          )}
        </div>
      )}
    </section>
  );
}
