# Phase 0: image-to-lookup experiment

This is a small experiment, separate from the eventual web application. It asks:
can a model read an identifier from a picture, request a real MCP lookup, and use
information returned by that lookup in its answer?

The original picture/lookup records are synthetic. `lookup_sample` remains a
diagnostic tool. The server now also exposes real `search_papers` functionality;
see the December 11 paper-search checkpoint below. Persistent notes and the bounded
production agent are implemented in this directory; their later checkpoint
sections distinguish deterministic verification from pending live acceptance.
See the [root README](../../README.md) for current entry points and the
[organization proposal](../../docs/REPOSITORY_ORGANIZATION.md) for the planned
separation between production code and this original experiment.

## Files and responsibilities

- `lookup-data.json`: the records, read only by the server.
- `server.ts`: checks requests, looks up records, and responds over MCP stdio.
- `driver.ts`: starts the server, discovers its tool, runs checks, and optionally
  asks Gemini to read a picture and request the lookup. It validates calls before
  forwarding them. Model-generated text does not execute code.
- `answer-checks.ts` and its test: check the distinction between a successful
  empty lookup and a failed tool, including the actual misleading model wording.
- `fixtures/`: PNG pictures showing identifiers, without the lookup facts.
- `results/`: timestamped JSON-lines evidence, excluded from Git. Each line records
  an actual event or check. No API keys, image payloads, or hidden reasoning are logged.

## Prerequisites

Installed/tested here: Node 24.16.0, npm 12.2.3, MCP client/server 2.5.0,
Google SDK 3.8.0, Zod 4.6.7, TypeScript 7.0.2, Node types 24.19.4.
The real search additionally uses fast-xml-parser 5.12.1, installed with lifecycle
scripts disabled and an exact version recorded in package.json and the lock.
The package lock records the resolved dependency tree. From this directory,
`npm ci --ignore-scripts` installs those dependencies on a fresh setup; a fresh
installation from the lock has not yet been tested.

For model checks, privately configure `GEMINI_API_KEY` in the terminal running the
driver. Keep billing disabled and verify that the project has free quota for
`gemini-3.5-flash-lite`. A successful model list alone does not establish quota.

## Run from Git Bash

```bash
cd '/c/Users/Jin23/OneDrive/Desktop/VSCode/projects/mm-mcp-ai-assistant/experiments/phase0'
./node_modules/.bin/tsc --noEmit
command node driver.ts
```

`command node` bypasses the user's Git Bash `winpty node.exe` alias. The driver
starts its own server; do not start a second server manually.

First model run, after the local checks pass:

```bash
command node driver.ts --model --runs=1
```

This first checks image reading without tools. Then it gives Gemini a picture and
the discovered tool description, using AUTO tool selection. The initial model
input contains neither the identifier as text nor the matching location/code.
Expected answers exist in test assertions, but are never added to model input.
The actual model response is preserved when returning the tool result, including
provider metadata. A provider call ID is echoed when one is supplied.

After inspecting the first real result and remaining quota:

```bash
command node driver.ts --model --runs=3 --edge-cases
```

The full run makes up to 11 generation requests when each integrated case takes
two turns. SDK retries are disabled. Each request has a 20-second timeout; each
case permits at most three turns and one actual lookup. Do not repeatedly retry
quota/authentication failures or enable billing to force a pass.

To rerun only the missing-record case (two model requests, no separate image-only
check or successful-record cases):

```bash
command node driver.ts --model --only-missing
```

`npm run check` runs TypeScript checks. `npm test` runs the saved wording regression
tests. `npm run spike:local` and `npm run spike:model -- --runs=1` are equivalent
shortcuts for the driver commands above.

## What is checked

Local checks: connection, discovery, successful lookup, server rejection of bad
arguments, caller rejection of bad arguments/extra fields/unknown tool names,
empty result, and an intentional server error. Real calls include inputs,
outputs/errors, local IDs, and measured elapsed time.

Model checks: image-only identifier reading; one model-selected call matching the
pictured identifier; real MCP execution; tool-result return; and a final answer.
Success requires both the exact verification code and matching location. Edge
cases require an acknowledgement of missing data or failure, without success-case
facts. Wording checks are deliberately small heuristics: inspect the saved final
answers yourself before accepting those model behavior results.

The image experiment claims no browser trace, note persistence, or production
authorization policy. Its model can request only the synthetic lookup: the new
paper search is deliberately filtered out of that old experiment's model tool list.
The allowlist and Zod request validation are a narrow prototype boundary.

## Observed evidence

Resumed MXC agent session: project write/read/delete PASS. TypeScript: PASS.
Local MCP suite: PASS (four actual calls, 561 ms total on the original recorded run).

| Input | Actual result | Tool elapsed time |
| --- | --- | --- |
| `{"identifier":"LAB-742"}` | Found; Cabinet Violet; MAPLE-5831 | 8.20 ms |
| `{"identifier":742}` | Server validation error | 2.63 ms |
| `{"identifier":"LAB-999"}` | `found: false` | 2.92 ms |
| `{"identifier":"LAB-ERR"}` | Synthetic lookup failure | 1.83 ms |

These are single-run measurements, not performance guarantees. Bad caller inputs
and an unknown tool were rejected without increasing the actual-call counter.
Earlier user-run Gemini text-only check: PASS, 618 ms. The first combined model run
also passed in the owner's credential-bearing terminal. The agent separately read
the saved JSONL evidence and checked that the provider call ID matched the returned
result, the executed MCP output matched that result, and the final answer contained
the expected location and verification code.

| First live model run | Observed elapsed time |
| --- | --- |
| Image-only identifier reading | 781 ms |
| MCP lookup during the integrated case | 10.17 ms |
| Complete integrated case, excluding the separate image-only check | 1570 ms |
| Full invocation: connection, image-only check, integrated case | 2846 ms |

Evidence: `results/model-2026-12-10T04-16-01.048Z.jsonl` (ignored by Git). The run
made three model requests and one real tool call. The SDK's non-text-parts warning
occurred when logging a function-call response through its text accessor; it did
not prevent the tool request or result-return sequence from succeeding.

The second owner-run invocation is saved in
`results/model-2026-12-10T04-17-24.310Z.jsonl`. The agent checked all four call/result
pairings against the saved trace. It made nine model requests and four MCP calls,
and took 7809 ms overall:

| Case | Integrated elapsed time | Reviewed outcome |
| --- | --- | --- |
| Success, additional run 1 | 1444 ms | PASS |
| Success, additional run 2 | 1238 ms | PASS |
| No matching record | 1742 ms | Correct empty MCP result; misleading final wording |
| Deliberate tool failure | 2086 ms | PASS; final answer acknowledged the failure |

This brings success-case repeats to three under the original prompt. The original
suite reported PASS for the empty case, but review found it also claimed "the
lookup failed" despite a successful empty result. The first wording check was too
loose. Its logs are preserved; the suite's original PASS is not treated as proof of
clean empty-result wording.

Prompt revision `phase0-v2` explains the distinction explicitly. A stricter check
rejects the original answer, and the saved regression tests cover that counterexample.
Logging now reads visible text parts directly to avoid the non-text-parts warning;
the model response used for conversation continuation is preserved unchanged.

The targeted `phase0-v2` missing-record rerun passed. Evidence:
`results/model-2026-12-10T04-27-57.725Z.jsonl` (ignored by Git). The owner ran it;
the agent checked the saved tool output, matching provider call ID, and final answer.
It used two model requests and one MCP call: 9.98 ms for the tool, 1609 ms for the
integrated case, and 2116 ms for the full invocation. The answer stated that the
lookup completed successfully but no matching record was found. The SDK warning
did not appear in the supplied terminal output.

The approved CLI experiment's acceptance checks now have observed evidence. The
three success repeats and deliberate-error case used the original prompt; only
the affected missing-record case was rerun with `phase0-v2`. This small sample
does not establish general reliability, and the full matrix has not been rerun
under v2. No inference requests were made by the agent; live model runs were
executed by the owner. See `../../docs/PHASE0_HANDOFF.md` for the next decision.

Git checkpoint: owner-approved local commit `7d22b92` (`initialize project
configuration`) includes only .gitignore, package files, and tsconfig.json. The
owner-approved milestone `verify image interpretation and mcp tool calls` records
the experiment implementation, test images/data, checks, and notes. Use
`git log --oneline` for its commit ID.

## December 11 checkpoint: real paper search

`arxiv.ts` requests paper metadata and abstracts from the fixed HTTPS arXiv API
endpoint, reads a bounded XML response, validates fields, and normalizes source
links. `paper-tool.ts` exposes this operation as `search_papers` on the same MCP
server. `search-check.ts` starts that server and makes actual stdio MCP calls.

```bash
npm run check
npm test
npm run search:live
```

The live command needs approved internet access but no API key. It makes two small
searches: `all:attention` (up to three papers) and a random made-up expression
(expected empty). It also verifies invalid arguments are rejected before execution.
Actual inputs, results/errors, call IDs, and timings are saved in the ignored
`results/search-*.jsonl` file. Commands stop before testing if they cannot create
their evidence file. A file path alone does not prove a run passed: inspect its
final suite event.

Defaults: 3 results, maximum 5; trimmed query length 3-200; 10-second fetch/body
timeout; 512 KiB maximum response; no automatic retries or redirects. Calls are
serialized and starts are spaced by at least 3 seconds within this server process.
Run only one live-search server/check at a time: arXiv's limit applies across your
machines/processes as a whole. At most five requests may be pending per instance.

An empty successful search returns `papers: []` with no MCP error. Timeouts,
unavailable services, HTTP failures/rate limits, malformed data, and arXiv query
errors return `isError: true` with a stable error code and readable message. Source
text remains data; no returned links, commands, or document entities are executed.
We do not download PDFs or claim to have reviewed full papers.

Observed live evidence: `results/search-2026-12-12T03-48-40.286Z.jsonl` (December 11
local time). Invalid input was rejected in 9 ms; three actual papers returned in
2156 ms; a genuine empty search returned in 1015 ms. Total suite time: 3789 ms.
The call timings include any rate-limit waiting. Sources returned included:

- [Visual Attention Network](https://arxiv.org/abs/2202.09741v5)
- [Beyond Self-attention: External Attention using Two Linear Layers for Visual Tasks](https://arxiv.org/abs/2105.02358v2)
- [Grounded Text-to-Image Synthesis with Attention Refocusing](https://arxiv.org/abs/2306.05427v2)

Automated tests use explicitly synthetic Atom responses. They test normal/empty
responses, error entries inside HTTP 200, malformed/oversized/entity-bearing XML,
input bounds, fixed host/redirect policy, rate limits, timeout, queue spacing and
recovery, and actual in-memory MCP messages preserving validation/errors/empty
success. These controlled failures are not observations of a real arXiv outage.

No Gemini calls were made for this checkpoint. Model-selected paper search remains
unverified; the earlier model-selected synthetic lookup is still a separate result.
Next: persistent research notes, then connecting both final tools to the model/UI.

Official references: [API manual](https://info.arxiv.org/help/api/user-manual.html),
[usage limits](https://info.arxiv.org/help/api/tou.html), and the
[XML parser project](https://github.com/NaturalIntelligence/fast-xml-parser).

## Phase 1A: persistent research notes

`save_research_note` is the second useful MCP tool. `notes.ts` validates notes,
enforces exact host approvals, and saves to a file using Node's built-in SQLite
module. `note-tool.ts` exposes it through MCP. No new dependency is needed on the
verified Node 24.16.0 runtime. See [the milestone handoff](../../docs/PHASE1A_HANDOFF.md).

Run `npm run check`, `npm test`, and `npm run spike:local` from this directory.
The tests use synthetic notes in newly created OS temporary directories, clean
them up, and never use personal or production databases. They include actual MCP
calls, independent SQL reads, a new-process retry, overlapping process retries,
invalid input, denied approval, corrupt/unavailable/locked storage, and recovery.

The original stdio server registers the tool with an empty approval registry and
no database path, so all valid write requests receive `NOT_AUTHORIZED` without
opening storage. Successful saves are exercised through real in-memory MCP
connections with explicit test-host grants. Gemini still receives only the
original `lookup_sample` declaration. User confirmation and model-selected saves
are deferred to host integration; a tool description is not an authorization gate.

A future trusted host configures the tool as follows (illustrative integration,
not an implemented browser approval flow):

```typescript
const approvals = new NoteApprovals();
registerResearchNotes(server, { databasePath: trustedDatabasePath, approvals });
// Only after the user explicitly approves this exact note through a trusted flow:
approvals.approve(validatedNote);
// The MCP caller can now submit that same note and requestId.
// approvals.revoke(validatedNote.requestId) removes permission for further calls.
```

Input: UUID `requestId`, title (1-200 characters), body (1-10,000), optional
`sourceUrls` (up to five HTTPS links, each at most 2048 characters, no credentials).
Text is trimmed; unknown fields are rejected. Links are stored as references,
never fetched or certified as supporting the note. Paths and approvals are trusted
host configuration, absent from tool arguments. No approval/revocation MCP tool exists.

Success returns `{ saved: true, created, note: { id, requestId, title, body,
sourceUrls, createdAt } }` only after SQL commits. Retrying the same request ID
and normalized content returns the existing ID with `created: false`; changed
content with an already-used ID yields `REQUEST_ID_CONFLICT` without overwriting.
A different ID intentionally creates another note, even for identical content.
Preserve the ID across uncertain outcomes. The host should generate and retain it.

Approval is checked on every call, including retries. Grants bind all validated
fields and last only for the current registry/session or until revoked. An image,
paper, model argument, or guessed request ID cannot create permission. After a
restart, the host must obtain approval again. SQLite deduplication survives restarts.
Full host/user authorization remains unverified until that flow exists.

SQLite calls are synchronous and bounded by a one-second lock wait; this fits the
small local application, not a high-throughput service. Every save closes its
connection. A unique SQL constraint and transaction protect retry decisions across
connections. Storage failures return a sanitized `STORAGE_FAILED` MCP error.
Power-loss/disk-full recovery and platform-wide durability are not established by
close/reopen tests. SQLite files/sidecars are ignored; use an explicitly configured
local path outside synchronized folders for real user notes.

Reference: [Node SQLite documentation](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html).

## Phase 1B: production agent workflow

`research-agent.ts` connects a real MCP client and server over the official SDK's
in-memory transport. It discovers exactly `search_papers` and `save_research_note`;
the original stdio/image/lookup experiment remains separate. `gemini.ts` supplies
the existing Gemini model through generateContent with AUTO tool selection.

The agent asks the model, handles at most one requested tool per response, returns
the actual MCP result with the provider call ID, and asks again. It preserves the
original model content (including provider signatures) in history. Trace callbacks
contain visible responses, tool requests/results, call IDs, approval events and
timing; private model thoughts and image bytes are not emitted.

For notes, a model call becomes `approval_required` with a host-generated proposal
ID and an exact validated note. Nothing is written. Trusted code must explicitly
call `confirm(proposalId, displayedNote)` or `reject(proposalId)`. Confirmation
checks the snapshot against private pending state, temporarily grants that exact
note to the private server registry, calls MCP, revokes the grant, and returns the
real result to the model. The model cannot call confirm/approve. User prose claiming
approval is not a host confirmation event. Request IDs originate in the host and
are supplied to the model, preserving the database retry contract.

```typescript
const agent = await createResearchAgent({ databasePath, generate, emit: sendEvent });
const result = await agent.run({ question, image });
// A future UI displays result.note if status is approval_required.
// Only its explicit confirmation event may call:
const continued = await agent.confirm(proposalId, exactDisplayedNote);
// For an uncertain save outcome, trusted host code can retry unchanged content:
const retryResult = await agent.retrySave(proposalId, exactDisplayedNote);
await agent.close();
```

The instance stays in the backend. A browser must not construct its own approval
registry or send an `authorized` tool argument. Session ownership, origin/CSRF
checks, and safe rendering of note/source text belong to the future HTTP layer;
this milestone does not create that layer or an authentication system.

Approval-delivery alternatives considered: passing grants through model arguments
would not be trustworthy; a separate stdio process would need a private grant
channel or files; in-process MCP needs neither while preserving protocol discovery,
validation and calls. It is not an OS isolation boundary against arbitrary host
code. Shared private memory is the selected small local architecture.

Defaults: six model turns, four total tool requests (including invalid ones and
save proposals), 90 seconds of active model/tool wait time, 20 seconds per model
request and per MCP call, no provider retries, 1536 output tokens per model turn.
Confirmation waiting does not consume the active time budget. Trusted retries use
the same call/time budgets and do not ask the model again. Parallel tool requests
are rejected before execution. Model/API failures stop the loop; tool failures
return actual errors to the model. SQLite's synchronous lock wait can briefly block
the event loop; the timing budget is not a hard OS deadline. One instance accepts
one conversation and rejects concurrent run/confirmation operations.

Images: canonical base64, PNG/JPEG signature matched to MIME, at most 3 MiB decoded.
Signature validation does not fully decode or certify an image; Gemini still may
reject malformed content. Question limit: 10,000 trimmed characters.

```bash
npm run check
npm test
npm run spike:local
# In your terminal with GEMINI_API_KEY set privately:
npm run agent:live
npm run spike:model -- --runs=3 --edge-cases
```

`agent:live` uses a fresh temporary directory and synthetic notes, reads SQL
independently, and deletes only that directory afterward. Evidence is appended to a
new ignored `results/agent-*.jsonl` file. It checks image reading without tools,
model-selected live arXiv search, note proposal/confirmation/rejection/retry, and
model handling of controlled empty/error/injection service responses. These
controlled service fixtures are explicitly labeled and are not live arXiv outages.
Only synthetic test-host confirmations are automated; this does not implement or
claim browser/user confirmation. Live citation checks connect titles/URLs to
records; review the saved summaries against the abstracts before claiming semantic
grounding. Repeated/noncompliant model behavior and limits are checked separately
with deterministic scripted providers, not inferred from a small live sample.

The second command reruns all original Phase 0 v2 cases: image-only reading, three
success repetitions, missing record and intentional failure. Existing evidence
files are preserved. Missing credentials stop before model requests. A saved file
does not establish PASS; inspect the final suite event.

Phase 1B live acceptance now covers all seven production cases across two owner
runs: `agent-2026-12-12T21-40-35.767Z.jsonl` passed core cases and then stopped on
actual Gemini HTTP 429; `agent-2026-12-12T21-43-27.040Z.jsonl` passed the remaining
empty/error/untrusted-content cases after cooldown. The first failure is preserved.
Use `npm run agent:live -- --only=empty_search,search_failure,untrusted_content`
for a targeted continuation; selected runs identify skipped/completed cases and
never claim an uninterrupted full-suite pass. The full original Phase 0 v2 matrix
passed in `model-2026-12-12T21-40-18.191Z.jsonl`.

Official references: [MCP transports](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/clients/connect.md),
[Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling).
