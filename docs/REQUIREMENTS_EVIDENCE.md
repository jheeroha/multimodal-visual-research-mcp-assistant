# Requirements and verification

These results distinguish actual provider calls from controlled tests. Raw traces,
local databases and screenshots are excluded from the repository; the commands
below allow reproduction with separate test storage and available provider quota.

| Requirement or boundary | Executed evidence |
| --- | --- |
| Browser image and question input | Automated Edge file upload and a separate manual browser upload both returned the expected Gemini answer. Paste-handler coverage used a synthetic clipboard event. OS clipboard paste remains unverified. |
| Two model-selectable genuine MCP tools | Actual Gemini requested search_papers and save_research_note through the production MCP client/server. |
| Real sources and grounded research output | Actual arXiv search returned Attention Is All You Need, 1706.03762v7. The proposed summary, saved source URL and final answer were compared with its returned abstract. Six later deterministic regressions use genuine MCP and scripted responses to verify arXiv link checks before note approval and for search-based answers. |
| Live tool activity | HTTP tests verified stream delivery before model completion. Browser checks rendered actual tool names, inputs, outputs/errors and correlated measured durations. Live search measured 452 ms; note save measured 40 ms. |
| Exact-content write authorization | Independent HTTP/MCP tests reject missing approval, changed content, wrong sessions, invalid Origin/CSRF and repeat confirmation. The live browser used an automated UI-confirm click, not a human review claim. |
| Actual persistent notes | Independent SQL readback/reopen matched the saved record; the cancelled request was absent. Automated tests also verify process-restart persistence and safe same-request retries. |
| Browser cancellation | Pending-note cancellation passed. HTTP tests verify that cancellation prevents a late model response from starting a tool. A stale-proposal cancellation regression passed. |
| Empty results, tool errors and rate limits | Controlled actual browser/HTTP/MCP checks distinguish empty success, service failure and provider 429. Responses are explicitly scripted; no new live outage or intentionally exhausted quota is claimed. |
| Bounded execution | Automated tests cover model/tool/active-time limits, parallel-call rejection and stalled responses. Provider and write operations are not automatically retried. |
| Setup and repository organization | One root npm setup; a clean disposable offline install of exact locked dependencies, type check and original local MCP regression passed. |

## Commands

Run from the root after the documented setup:

```text
npm run check
npm test
npm run spike:local
npm run browser:check
```

The accepted browser checkpoint had **45 passing tests**. After the citation
correction, TypeScript and all **51 deterministic tests** passed. Tests cover
unretrieved arXiv links in either note field, a version absent from search
results, valid links, source-free notes, and an unsupported search-answer link.
Read-only SQL verifies the permitted saves. The checks link supported arXiv
abstract, PDF and HTML URLs to a record retrieved in the active request.
They do not evaluate prose accuracy or require citations in source-free notes.
No live rerun was made for this change. The controlled
browser check uses real Edge/HTTP/MCP/SQLite with scripted provider/service
responses and a temporary database. It makes no Gemini request. The original
local MCP regression exercised four synthetic MCP operations successfully.

Live commands are documented in [README](../README.md). Run only deliberately
with privately configured credentials, isolated storage and sufficient quota.
The small live browser sequence received five actual Gemini responses and
reported 11,815 provider tokens. This is not total development-agent usage.

## Historical failures and qualifications

- The original full Phase 0 prompt-v2 matrix passed separately.
- All seven production-agent acceptance cases passed **across two runs**. The
  first run remained FAIL after actual Gemini HTTP 429; a selected continuation
  passed the three remaining cases. No uninterrupted full-suite pass is claimed.
- Empty/error/injection service inputs were fixtures. MCP transport and Gemini
  responses in the live agent suite were actual.
- The live browser sequence used the default database path. File creation time
  matched the test save and a read-only aggregate found the single synthetic
  record, supporting a fresh test-only database. It was not a dedicated temporary
  path. Controlled browser/tests used explicitly separate temporary databases.
- Initial browser-runner failures and the restricted-shell offline-cache failure
  remain in local evidence; they were not relabeled as successful executions.
- A separate manual browser walkthrough used a dedicated temporary database.
  The maintainer uploaded an image, reviewed search results, cancelled an
  unsupported note proposal and confirmed a matching proposal. Independent
  read-only SQL matched the receipt and found exactly one saved note. An
  earlier confirmation failed after the maintainer stopped the server before
  clicking. Manual OS clipboard paste remains unverified.
- The README embeds the selected diagram and links to the Excalidraw share.
  Signed-out link access and playback of the published demonstration are
  separate delivery checks.

See [architecture](ARCHITECTURE.md) and [AI assistance/corrections](../PROCESS.md).

## Demo rehearsal observations

| Observed issue | What the evidence showed |
| --- | --- |
| Gemini key absent at startup | The launch needed to load the saved key. Windows `npm start` now uses the local key file when the environment variable is unset. Git Bash startup was tested with a dummy key and separate storage. |
| Gemini HTTP 503 and HTTP 402 | The maintainer observed separate provider failures. Gemini reported service unavailability and later payment required. The browser originally grouped these as `HTTP_ERROR`. Live activity now displays the numeric status. A scripted HTTP 403 verified the display without exposing the raw provider error. |
| Broad arXiv search, timeouts and tool limit | An unscoped title search returned other papers. Later arXiv calls hit the 10-second fetch deadline, and one run exhausted its four-tool budget. The trace does not establish why arXiv was slow. A later paper-ID search returned the intended record. |
| Plain-text note approval | A model reply asked for approval in chat without opening the host review panel. The note instructions now ask for a structured proposal. A later owner-run search returned the intended paper, and the owner reported a save receipt after confirmation. That rehearsal receipt was not independently checked against SQLite. |

Controlled Edge checks verified browser formatting, real MCP and SQLite save and
cancel, and the numeric provider status display with scripted model responses.
Historical live and scripted evidence remain distinct.
