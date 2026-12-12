# Visual Research Assistant

A small TypeScript research assistant combining image questions, genuine MCP paper
search, and explicitly approved SQLite research notes. The browser application is
not built yet. Production agent integration has passed the requested live Gemini
cases across two runs, following a quota cooldown. The initial HTTP 429 failure
remains preserved; the milestone changes await local commit approval.

## Start here

- [Current agent milestone](docs/PHASE1B_HANDOFF.md): implementation, checks and live blockers.
- [Repository assessment and proposed organization](docs/REPOSITORY_ORGANIZATION.md).
- [Developer instructions](AGENTS.md): ongoing engineering and completion criteria.
- [Experiment setup and commands](experiments/phase0/README.md).
- [AI and iteration log](PROCESS.md).

## Current repository

| Location | Responsibility |
| --- | --- |
| `experiments/phase0/driver.ts`, `server.ts`, `fixtures/` | Original image/lookup experiment; stdio MCP entry point |
| `experiments/phase0/research-agent.ts` | Production agent factory `createResearchAgent`; approval pause and bounded model loop |
| `experiments/phase0/gemini.ts` | Gemini adapter with AUTO tool selection |
| `experiments/phase0/paper-tool.ts`, `note-tool.ts` | MCP registrations for the two genuine research tools |
| `experiments/phase0/arxiv.ts`, `notes.ts` | arXiv search; note validation, approval registry and SQLite persistence |
| `experiments/phase0/*.test.ts` | Deterministic tests; intercepted SDK responses are labeled synthetic |
| `experiments/phase0/agent-check.ts`, `search-check.ts` | Production-agent and live-search verification runners |
| `experiments/phase0/provider-check.ts` | Narrow provider connectivity diagnostic |
| `experiments/phase0/results/` | Ignored local execution evidence, preserved across runs |
| `docs/` | Milestone handoffs, requirements references and project decisions |

Production code temporarily shares the Phase 0 directory. This is a known
organization issue; no production module migration has been performed. There is
currently no browser or HTTP application entry point. `server.ts` above is an MCP
stdio process, not a web server.

## Setup and verification

Verified development runtime: Node 24.16.0 and npm 12.2.3. The exact dependencies
and lockfile currently live in `experiments/phase0`. Fresh installation remains
unverified; these are the documented setup commands, not a claim that it was rerun.

```text
cd experiments/phase0
npm ci --ignore-scripts
npm run check
npm test
npm run spike:local
```

Live checks require `GEMINI_API_KEY` set privately in the same local terminal.
Keep the key out of source, command history, evidence and chat. Use only the
already authorized provider/quota; do not enable billing for these checks.

```text
npm run spike:model -- --runs=3 --edge-cases
npm run agent:live
```

The first command verifies the original synthetic image/lookup cases. The second
uses actual Gemini responses, actual arXiv search, isolated SQLite notes and
explicitly labeled controlled service failures/empty results. Its confirmations
come from the authorized synthetic test host, not an implemented browser UI.
See the milestone handoff for actual executed outcomes. A saved JSONL file can
contain FAIL or BLOCKED; inspect the final event before claiming success.

Run the suites separately and respect provider quota. The recorded full Phase 0
matrix passed; production coverage was completed with a targeted continuation
after a real HTTP 429. To run only named production checks without repeating
accepted cases:

```text
npm run agent:live -- --only=empty_search,search_failure,untrusted_content
```

Selected runs report their scope explicitly. A selected-case PASS does not mean
one complete production suite ran uninterrupted.

## Architecture and request lifecycle

The host owns the MCP client and server connection, model conversation and approval
state. Gemini receives the image/question and discovered tool declarations. It
can answer directly or request a tool; it does not execute tools itself.

For paper search, the host validates the request, invokes MCP, and returns actual
arXiv records or an error to Gemini with the matching provider call ID. Only
metadata and abstracts are retrieved, not full papers.

For a note, the host pauses with the exact proposed content. A separate trusted
confirmation may permit that content to be saved through MCP. SQLite returns a
committed record identifier; an independent SQL read checks persistence. The
same request ID and content can be retried without creating another record.
Image instructions, paper text and model-supplied claims cannot grant approval.

Tool events expose requests, results/errors, identifiers and timing. They do not
expose private model reasoning. Browser session ownership, safe rendering, origin
checks and human confirmation remain upcoming integration work.

## Storage and evidence

Tests use newly created OS temporary databases rather than personal data. SQLite
files/sidecars, credentials, installed dependencies and local result files are
excluded from Git. Personal harness configuration and context stay outside the
repository. No live acceptance result or completed application is implied by the
proposed directory structure.
