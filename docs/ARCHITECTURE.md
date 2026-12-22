# Architecture and request walkthrough

The browser/HTTP layer now wraps the previously verified agent and tools.
Controlled real-browser checks and a small actual Gemini/arXiv browser sequence
passed. See [requirements and verification](REQUIREMENTS_EVIDENCE.md) for executed
evidence and its limits.

## System map

```mermaid
flowchart LR
  B[Browser: image/question, answer, trace, exact-note panel]
  subgraph H[Trusted local Node host]
    HTTP[HTTP boundary: session cookie, CSRF, origin and input checks]
    A[Bounded agent loop and private proposal state]
    GATE[Exact-content host confirmation]
    MCP[MCP client and server: official SDK in-memory transport]
    HTTP --> A
    HTTP --> GATE
    A --> GATE
    GATE --> MCP
    A <--> MCP
  end
  B <-->|JSON requests / streamed NDJSON events| HTTP
  A <-->|image, question, tool request/result with call ID| GEM[Gemini: AUTO tool selection]
  MCP <-->|search_papers| ARX[arXiv metadata and abstracts]
  MCP <-->|save_research_note| DB[(Local SQLite notes)]
```

The official MCP client and server exchange actual protocol messages inside one
process. In-memory transport avoids a separate grant-delivery channel; it is not
an operating-system isolation boundary. The model requests calls, while the host
validates and executes them. Only `search_papers` and `save_research_note` are
advertised to the production agent.

## One request, end to end

1. The browser obtains its session and CSRF token from `GET /api/session`. The
   server retains session ownership; its cookie is HttpOnly and SameSite Strict.
2. `POST /api/runs` sends the question and optional PNG/JPEG image. The host checks
   origin, CSRF, content type and input limits before creating the session's agent.
3. Gemini receives the image/question and discovered tool schemas with AUTO
   selection. It may answer directly or request one tool. Original model metadata
   and provider call IDs are preserved in the conversation.
4. A search request is validated and invoked through MCP. The server obtains real
   arXiv records and returns them to the agent. An empty result is successful;
   operational errors are labeled as errors. Retrieved text is untrusted data.
5. Before showing a proposal, the agent checks arXiv paper URLs in the source
   list and note body against successful search records from that request.
   Search-based answers use the same check. A matched URL establishes retrieval.
   Review the summary against the underlying text for factual accuracy.
   A valid save request pauses with a proposal ID and the exact validated note. The
   browser displays the title, body and source links without silently editing them.
6. Explicit confirmation calls `POST /api/runs/:id/confirm`. The host verifies the
   owning session, CSRF, proposal ID and exact snapshot before temporarily granting
   that write. A model claim of permission cannot create a grant. Cancel uses the
   owning session's `/api/runs/:id/cancel` endpoint.
7. MCP calls the note operation; SQLite commits and returns the record ID. The
   grant is revoked. Reusing the same request ID/content returns the existing
   record; changed content with that ID conflicts instead of overwriting it.
8. The host streams observable events and the final result as NDJSON. The browser
   shows tool names, inputs, outputs/errors and measured durations using safe text
   rendering. Sources come from actual returned paper records.

An approved write may already have committed before a later model/network error.
The UI retains the actual save receipt and must not invent a rollback or retry
the write automatically. Rate limits stop provider execution and require a clear
cooldown state. Cancellation stops further work; persistence is determined by the
actual operation result, not by the final model sentence.

## Boundaries and limits

- API credentials and approval grants stay in the backend. The local service binds
  to loopback; browser session ownership is separate from model instructions.
- The entry point is `server/src/index.ts`; `server/src/http/app.ts` owns HTTP
  lifecycle and routing. Static files are served from a fixed public allowlist;
  all API operations retain origin/session checks. This is a local prototype,
  not an authenticated Internet deployment.
- The accepted agent defaults are six model turns, four tool requests, 90 seconds
  of active model/tool time and 20-second model/MCP waits; provider retries are off.
  User confirmation waiting does not consume active execution time.
- Note input validation and SQLite persistence live with the note service;
  authorization is checked independently of model obedience. Source links are
  references and are not fetched or certified by the note tool.
- Original Phase 0 code and historical traces remain under `experiments/phase0`.
  Maintained agent/MCP/tool code is under `server/src`; browser files are under
  `client`. No optional evaluation framework is required for delivery.

## Excalidraw artifact and shareable link

The editable diagram is [architecture.excalidraw](architecture.excalidraw). It
contains component boxes, trust boundary and numbered data-flow arrows. JSON
validation is not proof that the editor rendered it correctly.

1. Open Excalidraw and import the local file through its Open/import action.
2. Check that all labels and arrows are readable and match the final source/API.
3. Create a shareable view link using the editor's current sharing controls.
4. Test that link in a signed-out/private browser window before using it in
   external deliverables. Do not expose keys, personal notes or logs.

**Shareable diagram URL: PENDING — owner import, visual check and sharing required.**
Do not submit this placeholder or claim the link exists before it has been tested.
