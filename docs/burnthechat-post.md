# Burn The Chat — submission draft (not posted)

> Draft only. Nothing here has been posted. Record the video, fill in the link and the teammates, and post it yourself.

**Name:** RefundProof — Ask about this case

**One-liner:** Ask a PayPal refund case a question in your own words — "Can I refund this?", "Why does this need an
admin?" — and get a working OpenUI screen built from RefundProof's own readiness checks, approvals and operation
records, never a chat reply that could say "go ahead".

**Track:** Slow Burn (Application)

**Repo:** https://github.com/gnanam1990/paypal-refundproof

**Video:** _YouTube or Loom link — to add after recording_

**Teammates:** _names and X handles — to add before posting_

## What it does

RefundProof turns a customer refund into a durable operation: redacted evidence, a real PayPal sandbox capture, a
bounded proposal, an approval bound to one exact revision digest, one idempotent refund request, and reconciliation
when the network loses the answer.

Each case page has an **Ask about this case** panel. Every question gets its own screen:

- "Can I refund this?" → the six readiness checks computed in code, the capture and the evidence.
- "Why does this need an admin?" → the approval status, the approver-role check and the policy note.
- "What happened to the last attempt?" → every refund operation in order, with a link to its timeline.
- "Show me exactly what was approved" → the proposal, its digest, the approval and the cited evidence.

The model only picks and orders components and chooses fixed messages by key. It writes no sentence: every title and
note comes from a table in RefundProof's code, and a key is refused unless it is true for the case ("Every check
passes" only when every check passes). Every amount, date, ID and digest comes from the server's case facts. A program
that fails validation is replaced by a code-built screen, and the panel says so. Generated screens cannot approve,
send, retry or cancel a refund: the only actions open the existing approval or operation page.

## How OpenUI is used

- One renderer-free spec (`src/openui/refund-spec.ts`) drives the system prompt, the `createParser` schema and the
  React library in `app/ui/refund-library.tsx`.
- The server validates the whole program with `createParser` before streaming one line: known components, exact refs,
  offered actions only, node, depth, block and size caps, and fixed message keys whose conditions hold.
- Streamed OpenUI Lang is rendered with `<Renderer>` from `@openuidev/react-lang`; components read host facts by ref.
- Replay mode (default) needs no key. Live mode calls Thesys from the server only and sends refs and states, never
  evidence text, amounts, IDs or customer data.

## 1-minute video script

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:08 | Case page for a 750.00 USD contract-stub capture, evidence and proposal visible | "RefundProof makes refunds provable. Here is a case waiting on a decision." |
| 0:08–0:20 | Ask "Can I refund this?" — readiness checklist, capture card, evidence | "I ask in plain words and get a screen: six checks computed by code, the capture and the evidence." |
| 0:20–0:30 | Ask "Why does this need an admin?" — ApprovalStatus and the approver-role check | "The policy sends this amount to an admin. The screen shows who must approve and why." |
| 0:30–0:40 | Ask "What happened to the last attempt?" — OperationTimeline; click it to open the operation page | "Every attempt, in order. The button only opens the existing timeline; nothing is sent from here." |
| 0:40–0:50 | Ask "Show me exactly what was approved" — ProposalSummary with digest | "Exactly what was approved, down to the digest the approver signed off on." |
| 0:50–0:56 | Mode label "Replay layout (built by code)"; open **View OpenUI Lang** | "Underneath is OpenUI Lang, checked before it renders. The model picks blocks and message keys; code owns every word and number." |
| 0:56–1:00 | RefundProof title | "RefundProof. Ask the case, not a chatbot." |

## X post (draft — do not post from here)

> "Can I refund this?" shouldn't get a chatbot's guess. Ask a RefundProof case in your own words and get a working
> screen: readiness checks, approvals and every PayPal attempt, from records the code computes.
>
> Built with @openuidev for #BurnTheChat (Slow Burn). The model only arranges components and picks fixed messages; it
> can't write "go ahead".
>
> Repo: https://github.com/gnanam1990/paypal-refundproof
> Video: <YouTube or Loom link>

## Honest limits (say these if asked)

- **Live Thesys mode has not been run against the real API.** It is tested with fake providers only; the demo and
  video use replay mode, and the panel says so.
- Replay mode picks the screen with a keyword match on the question; unusual phrasing gets the overview screen.
- The demo uses a labelled contract-stub capture (`STUB-CAPTURE-0005`) and the PayPal sandbox, never live money.
- Fixed messages make live answers less varied than free text: a new sentence needs a new key in code.
