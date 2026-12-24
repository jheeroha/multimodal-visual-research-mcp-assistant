# Visual Research Assistant

A local web app for asking questions about images, finding real arXiv papers,
and saving research notes after reviewing and confirming their exact content.
Gemini chooses when to use the two genuine MCP tools. The browser shows actual
tool inputs, outputs/errors, measured durations, source links and save receipts.

## Run locally

Verified on Windows with Node **24.16.0** and npm **12.2.3**. Native TypeScript
execution and SQLite are used; the browser assets need no build step. Install
dependencies from the project root:

```text
npm ci --ignore-scripts
```

Start the app from the project root in Git Bash or PowerShell:

```bash
npm start
```

On Windows, the app reads `GEMINI_API_KEY` from
`%LOCALAPPDATA%/VisualResearchAssistant/gemini.env` when the environment variable
is unset or empty. Set up the file once outside the repository with a line in
the form `GEMINI_API_KEY=your_key_here`, replacing the placeholder privately.
Check that the file is named `gemini.env` rather than `gemini.env.txt`. A nonempty
environment variable takes precedence. If Git Bash still has an old key, run
`unset GEMINI_API_KEY` before `npm start` to use the saved file.

For one PowerShell session, you can skip the file and use this hidden prompt:

```powershell
$privateKey = Read-Host 'Gemini API key' -AsSecureString
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', $privateKey).Password
Remove-Variable privateKey
npm start
```

Open the **exact URL printed by the server**, normally `http://127.0.0.1:3000`.
`localhost` is intentionally a different host. Look for `Gemini configured` in
the startup output. If it says `Gemini key absent`, check the saved file path or
the environment variable, then restart. The page can load without a key, with
questions disabled. The
model is `gemini-3.5-flash-lite`; existing provider access/quota is required.
Credentials stay in the backend and must never be committed or pasted into chat.
Questions/images are sent to Gemini; use nonsensitive demo material.

Notes default to `%LOCALAPPDATA%/VisualResearchAssistant/notes.sqlite` on Windows
(the OS temporary directory is the fallback). The full path is printed at startup.
Keep real storage outside synchronized folders. `RESEARCH_NOTES_DB` overrides it;
`PORT` overrides port 3000. For isolated acceptance/demo storage:

```powershell
$env:RESEARCH_NOTES_DB = Join-Path $env:TEMP ('vra-demo-' + [guid]::NewGuid() + '.sqlite')
npm start
```

Keep that terminal open; stop with Ctrl+C. Reuse the same database path to retain
notes across restarts. Do not change it between saving and checking persistence.

For a fresh demo in Windows Git Bash, stop the current server and run:

```bash
demo_dir=$(mktemp -d) && RESEARCH_NOTES_DB="$(cygpath -w "$demo_dir")/notes.sqlite" npm start
```

## Use the application

1. Choose a PNG/JPEG image or paste a copied image (up to 3 MiB), then enter a
   question. Text-only research questions also work.
2. Ask for related papers. Inspect the live activity panel for `search_papers`
   inputs/results and open returned sources. These are abstracts, not full-paper reviews.
3. To save a note based on a search, request the search and note proposal together.
   For example, “Find arXiv paper `id:1706.03762`. Use the retrieved abstract and
   URL to propose a short note for review.” Review its displayed title, body and
   sources. **Confirm save** permits that exact write. **Cancel note** saves nothing.
4. A successful `save_research_note` result shows a committed record ID. A proposal
   or model statement alone is not proof of persistence.

Cancel request stops further agent work. An approved write already committed
remains saved; its receipt survives a later model failure. On rate limits, wait
before another request. There are no automatic provider/write retries. If a
connection drops during a save, its outcome may be uncertain: do not blindly
resubmit. The UI deliberately has no retry-save control.

## Repository map and entry points

```text
client/index.html          browser page
client/src/                safe DOM rendering, stream handling and styles
server/src/index.ts        local HTTP process and environment configuration
server/src/http/app.ts     sessions, origin/CSRF, limits and streamed routes
server/src/agent/          bounded conversation, Gemini adapter, safe diagnostics
server/src/mcp/            the two MCP tool registrations
server/src/tools/          arXiv and note validation/approval/SQLite operation
server/test/               deterministic, HTTP, MCP and persistence tests
scripts/                   controlled browser check, live checks and diagnostics
experiments/phase0/        preserved original experiment, fixtures and history
docs/                      architecture, evidence, demo and checkpoint handoffs
package*.json, tsconfig.json  one root dependency/compiler setup
```

Production code never imports the experiment. Tests/scripts explicitly reuse
its nonsensitive fixtures. Evidence in `results/` and `experiments/phase0/results/`
is local and ignored, as are secrets, dependencies and SQLite files/sidecars.

## System Architecture

![Visual Research Assistant system architecture and tool execution flow](docs/architecture.png)

[View in Excalidraw](https://excalidraw.com/#json=Kq06-ShjN4jVucFrnbZam,XvhslNQXKVChhTMWuoedEQ) | [Download the editable diagram](docs/architecture.excalidraw)

The browser sends an image/question to the local HTTP host. The host owns the
session, conversation and private approval state. Gemini answers or requests a
tool. The host validates arguments, invokes the official MCP client/server over
actual in-memory protocol transport, and returns the result with its matching
provider call ID. It streams observable events as NDJSON: tool operations and
results, not private model reasoning.

A note request pauses the loop. Only a matching confirmation from the owning
browser session grants that exact write. HttpOnly SameSite Strict cookies,
exact Host/Origin checks, CSRF tokens, bounded inputs and safe text rendering
protect the HTTP boundary. Image/paper instructions and model permission fields
cannot grant authorization. SQLite request IDs provide deduplication: unchanged
approved retries return the same record; changed content conflicts.

Limits: six model turns, four tool requests, 90 seconds of active work and
20-second model/MCP waits. Confirmation waiting is excluded. Sessions expire after
30 minutes of inactivity; sessions, retained requests and concurrent operations
are capped. Restarting loses pending proposals/sessions, not saved notes.

See the [architecture walkthrough](docs/ARCHITECTURE.md) for the full request and approval flow.

## Verification and evidence

```text
npm run check
npm test
npm run spike:local
npm run browser:check
```

`browser:check` uses installed Windows Edge (or `BROWSER_PATH`) with a fresh
profile/database. It exercises the real browser/HTTP/MCP/SQLite workflow using
**scripted model/service responses**, including empty/error/429 cases. It makes
no Gemini request. Clipboard-handler coverage uses a synthetic paste event;
it does not prove every OS clipboard workflow.

Final delivery evidence includes **51 passing deterministic tests**, the controlled
browser check, a small automated **live Gemini/arXiv browser run**, and a separate
manual walkthrough using a dedicated temporary database. A clean disposable
offline install, type check and original MCP regression passed.
See [requirements and verification](docs/REQUIREMENTS_EVIDENCE.md) for executed
outcomes, reproduction commands and qualifications.

Run live commands deliberately, respecting quota:

| Command | Actual operation |
| --- | --- |
| `npm run browser:check -- --live` | Running key-configured app at port 3000; Gemini/arXiv and one UI-confirmed test note. Requires isolated storage; automated clicks are test actions, not a human review claim. |
| `npm run agent:live` | Gemini, real arXiv, isolated SQLite; labeled synthetic empty/error/injection inputs |
| `npm run spike:model -- --runs=3 --edge-cases` | Original full prompt-v2 image/lookup matrix |
| `npm run search:live` | Public arXiv through stdio MCP, no Gemini |
| `npm run provider:check -- --headers` | Local intercepted header validation, no provider request |
| `npm run provider:check -- --sdk` | One tiny actual Gemini request, no automatic retry |

Historical Phase 1B accepted all seven cases **across two runs**. The first run's
actual HTTP 429 remains FAIL; the continuation passed the remaining cases. The
full Phase 0 prompt-v2 matrix passed separately. Earlier evidence remains intact.

## Delivery status and limitations

This is a **local, single-process prototype**, not an Internet-deployed service.
Loopback sessions/CSRF are not user authentication or an OS sandbox. There is no
cloud database, multi-user deployment or note-editing/listing UI. Image signatures
and size are checked; this is not a full image sanitizer. Model quality and
provider/arXiv availability vary. Process-restart persistence is tested;
power-loss durability is not established.

The manual browser walkthrough passed using file upload. OS clipboard paste
remains unverified. Optional evaluation is deferred.

See [PROCESS.md](PROCESS.md) for AI assistance and actual corrections, and
[architecture](docs/ARCHITECTURE.md) for the system walkthrough and editable diagram.
