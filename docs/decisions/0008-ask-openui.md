# DR-0008: Ask about a case with OpenUI

Date: 2026-12-17. Status: ACCEPTED.

## Context

Operators and approvers ask the same few questions about a case: can it be refunded, why does it need an admin, what
happened to the last attempt, and what exactly was approved. The answers already exist in the case records, but
they are spread across the case, approval and operation pages.

## Decision

- Add `POST /api/cases/:caseId/ask`. It answers with an OpenUI Lang program and streams it as server-sent events
  (`facts`, `program`, `done`).
- Compute readiness in code (`refundReadiness`). The model never decides whether a refund may go ahead.
- Give the model references and states only. Evidence text, amounts, IDs, digests and customer data stay on the
  server and in the browser's host data.
- Validate the whole program before streaming the first line. If validation fails, or the provider fails, use a
  layout built in code. Replay mode, which needs no key, uses the same code path.
- Allow only two actions, `OpenApproval` and `OpenOperation`, and only for references the server
  offered. Both navigate to existing pages.
- (2026-12-18) The model writes no sentence. `Answer` takes a title key and `Notice` takes a note key from
  `src/openui/refund-messages.ts`; the host shows the fixed text and tone. Each key carries a condition on the facts
  (verdict, approver role, last operation state, and so on), and the validator refuses a key whose condition fails.

## Alternatives

- Free-form chat text. Rejected: it cannot be checked and it can state wrong figures.
- Let the model see figures and evidence. Rejected: it would leak customer data to a third party and let the model
  restate money.
- Stream model tokens directly. Rejected: a program could be shown before it fails a check.
- Let the model write short titles and notes, and block known permission phrases ("safe to refund", "you can
  proceed"). Used until 2026-12-18, then replaced: a phrase list always misses a wording, as a review showed with
  "safe to execute". Fixed keys leave no free text to filter.

## Consequences

- The answer is slower to start in live mode, because the whole program is checked first. Replay streams at once.
- New components need a spec entry, a renderer, a validator rule and a code-built layout.
- A new sentence needs a new key, text and condition in the message table; the model cannot improvise wording, so
  live answers are less varied than free text would be.
- Live mode sends the question text to the model provider. The README says so.
