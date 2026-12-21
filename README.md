# Visual Research Assistant

A small TypeScript research agent combining image questions, genuine MCP paper
search, and explicitly approved SQLite notes. The browser/HTTP application is not
built yet. Phase 1B passed all seven production acceptance cases across two runs;
the first run's HTTP 429 failure remains part of the history.

## Start here

- [Relocation handoff](docs/RELOCATION_HANDOFF.md): current structure and verification.
- [Accepted agent milestone](docs/PHASE1B_HANDOFF.md): actual live results and limitations.
- [Developer instructions](AGENTS.md) and [AI iteration log](PROCESS.md).
- [Original feasibility experiment](experiments/phase0/README.md).
- [Organization assessment and migration rationale](docs/REPOSITORY_ORGANIZATION.md).

## Repository map

```text
package.json / package-lock.json / tsconfig.json   one root npm/TypeScript setup
server/
  src/
    agent/                 model adapter, bounded agent loop, safe error diagnostics
    mcp/                   paper and note MCP registrations
    tools/                 arXiv operation and note validation/approval/SQLite service
  test/                    production deterministic and MCP integration tests
scripts/                   live acceptance, live search and provider diagnostics
experiments/phase0/         original lookup driver/server, data, image fixtures, checks
docs/                      requirements references, decisions and checkpoint handoffs
```

The production entry point is the exported
[`createResearchAgent`](server/src/agent/research-agent.ts) factory, configured
with a database path, a model adapter and an event callback. The
[Gemini adapter](server/src/agent/gemini.ts) supplies the existing model.
There is no HTTP listener or browser entry point yet; no placeholder frontend
directory is created. `experiments/phase0/server.ts` is the original MCP stdio
fixture process, not a web server.

Production source does not import experiment code. Production tests/live scripts
reuse the original nonsensitive image fixtures; the direct live-search runner
uses the original stdio server with the maintained MCP registrations. Those
dependencies are explicit paths rather than duplicated implementations.

## Setup and local checks

Verified development runtime: Node 24.16.0 and npm 12.2.3. Run npm commands from
the repository root. Exact dependency versions and integrity records are in the
root package/lockfile. A fresh installation remains unverified; relocation reused
the already installed dependencies without an install or upgrade.

```text
npm ci --ignore-scripts
npm run check
npm test
npm run spike:local
```

The deterministic tests use real MCP messages, isolated SQLite files and labeled
synthetic service/SDK responses. They do not call Gemini or live arXiv. The local
spike runs the original lookup/MCP plumbing without calling the model; image
interpretation requires the separately documented live model check.

## Live commands and evidence

Set `GEMINI_API_KEY` privately in the local terminal used for model checks. Never
put it in source, command arguments, evidence or chat. It must contain printable
ASCII characters; local header validation does not establish provider validity.
Use only the already authorized provider/quota; do not enable billing for tests.

| Command | Actual external operation |
| --- | --- |
| `npm run spike:model -- --runs=3 --edge-cases` | Gemini; full original prompt-v2 image/lookup matrix |
| `npm run agent:live` | Gemini, one live arXiv query, isolated SQLite and labeled controlled empty/error/injection cases |
| `npm run search:live` | Two live public arXiv requests through stdio MCP; no Gemini |
| `npm run provider:check` | Credential-free GET to Google's endpoint; HTTP 404 still proves connectivity |
| `npm run provider:check -- --headers` | Local intercepted header validation; no provider request or raw header values |
| `npm run provider:check -- --sdk` | One tiny actual Gemini request with retries disabled |

Respect provider quota and run live suites separately. For a targeted continuation:

```text
npm run agent:live -- --only=empty_search,search_failure,untrusted_content
```

Selected runs report requested/completed/skipped cases and do not claim an
uninterrupted full-suite pass. The accepted Phase 1B evidence records a real 429,
then successful continuation after cooldown; no retry policy was relaxed.

New production runner traces go to ignored root `results/`. Original experiment
traces still go to ignored `experiments/phase0/results/`, where all historical
evidence remains untouched. A saved file can contain FAIL or BLOCKED; inspect its
final event. Historical handoffs describe the paths/commands used at their
checkpoint; use this README for current commands. Local evidence is intentionally
not committed; tracked handoffs record outcomes and reproduction instructions.

## Architecture and request lifecycle

The host owns the MCP connection, model conversation and private approval state.
Gemini receives the image/question and discovered tool declarations. It can answer
directly or request a tool; the host validates and invokes the operation through
MCP, then returns its actual result with the matching provider call ID.

Paper search retrieves validated arXiv metadata and abstracts, not full papers.
Empty results remain distinct from service errors. A note request pauses with the
exact proposed content. A separate trusted confirmation can permit that exact
write; neither image/source instructions nor model arguments can grant approval.
SQLite returns a committed identifier; unchanged retries reuse that record.

The agent preserves the accepted six-turn/four-request limits, active-time budget,
timeouts and no-provider-retry policy. Tool events show inputs, results/errors,
correlation IDs and timing, not private model reasoning. The relocation changed
paths and package organization only, preserving these controls.

## Next browser slice and boundaries

Introduce a small image/question page and HTTP entry point around the existing
agent, with streamed trace events and the final answer. Display the exact note
title/body/source links with explicit confirm/cancel controls. Bind each proposal
and confirmation to its owning browser session; validate request origin/CSRF and
render untrusted text safely. Keep credentials and approval grants in the backend.

Handle HTTP 429 honestly with a recoverable rate-limit state and clear cooldown
guidance. Preserve the proposal/request identifier when appropriate; never blindly
retry writes or announce a save without its committed result. Browser cancellation,
session security and real human confirmation still require implementation and
verification. No browser/authentication framework was added during relocation.

Local SQLite files/sidecars, credentials, installed dependencies, traces and
generated output are excluded from Git. Personal harness configuration/context
remain outside the repository. Use isolated databases for verification and an
explicit local storage path outside synchronized folders for real notes.
