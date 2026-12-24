# Development process and AI assistance

Codex CLI assisted with implementation, SDK investigation, tests and review.
The maintainer ran credential-configured provider checks and reviewed the results.
Gemini is the application's multimodal model; controlled tests also use clearly
labeled scripted responses. AI-generated changes were checked against actual
MCP results, storage records and the recruiting assignment's requirements.

## Specific mistakes and corrections

### Empty results were described as execution failures

An early test accepted an answer that said a missing sample's lookup failed even
though the tool successfully returned `found:false`. The assertion only checked
for acknowledgement of missing data. The prompt and answer check were tightened,
and the actual bad wording was retained as a regression fixture. A targeted live
rerun and later full prompt-v2 matrix passed. A successful query with no match is
different from an operational failure.

### URL validation threw instead of rejecting invalid input

Independent review tried a malformed source URL. A custom validator attempted to
construct a URL after basic validation had already failed, producing a parser
exception. Guarding parsing with `URL.canParse` restored the intended structured
invalid-input result. The malformed URL was added to the regression cases.

### Cancellation could leave a stale note proposal

Security review found that cancellation during proposal emission could return a
pending proposal even though cleanup had closed its agent. Cancellation is now
checked immediately after proposal emission, and the HTTP boundary normalizes an
aborted pending result. A regression test verifies that cancellation leaves no
actionable proposal or saved record. This was a state-consistency defect, not a
demonstrated unauthorized write.

### Browser verification selected the wrong target

Initial headless Edge checks timed out because the runner selected an extension
background target rather than the application page. Selecting the debugging
target by `type === 'page'` fixed the runner. The subsequent controlled browser
workflow passed; the failed records were retained locally rather than relabeled.

### A note cited a paper absent from the search results

During the manual walkthrough, a broad search returned other papers while
Gemini proposed a note citing the intended paper from outside the retrieved
results. The maintainer cancelled that note and used a title-scoped query to
retrieve the intended record. The existing citation assertion was confined
to an acceptance script. The agent now checks arXiv paper links in the note's
source list and body against successful results from the same request before
showing a proposal. Search-based final answers use the same check.

Scripted model responses through genuine MCP confirmed that mismatched links
and an unretrieved version are rejected before approval or storage, while
matching citations and source-free notes still save after explicit confirmation.
The full deterministic suite passed 51 tests, including six citation regressions.
No new live provider requests were made. Matching a link establishes the source
was retrieved, while the summary still needs factual review.

### The browser showed Markdown markers and note approvals in chat

The browser originally rendered the whole assistant reply as plain text. A live
reply exposed formatting markers. The browser now renders common headings,
lists, bold text, code and links using DOM elements. Model-supplied HTML stays
inert. The controlled Edge check verifies the formatting and safe link handling.

During demo practice, Gemini sometimes asked for permission in chat after a
successful search instead of requesting a note proposal through MCP. The review
panel requires a structured proposal, so those replies presented no save or
cancel buttons. The agent instructions now say to request the proposal once the
note is ready, and to leave confirmation to the app. A later live walkthrough
returned the intended paper and showed a save receipt after the maintainer
confirmed. Model tool choices can still vary with the request.

## Verification and remaining limits

The functional checkpoint passed TypeScript checks and 45 automated tests.
Controlled browser checks exercised actual browser/HTTP/MCP/SQLite operations with
scripted model/service responses. A separate small live sequence used actual
Gemini and arXiv, confirmed a proposed note through the UI, and cancelled another.
Independent read-only SQL verified the saved record and absence of the cancelled
request. Automated UI confirmation is not evidence of a human's personal review.

That live sequence used the default database path. Creation time and an aggregate
count supported a fresh test-only database; it was not a dedicated temporary-path
database. Controlled checks used separate temporary databases. Further manual
checks should explicitly select temporary storage before launch.

The full original Phase 0 prompt-v2 matrix passed. All seven production-agent
acceptance cases passed across two runs: a real HTTP 429 interrupted the first
run, and a targeted continuation passed the remaining cases. The interrupted run
remains a failure. Empty/error/injection service inputs were controlled fixtures,
not observations of a live arXiv outage. Raw local evidence is not published.

See [verification and reproduction](docs/REQUIREMENTS_EVIDENCE.md), the
[architecture](docs/ARCHITECTURE.md) and [setup instructions](README.md).
