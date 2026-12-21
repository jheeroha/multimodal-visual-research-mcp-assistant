import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { createResearchAgent } from '../agent/research-agent.ts';
import type { AgentEvent, AgentResult, Generate } from '../agent/research-agent.ts';
import { createArxivSearch } from '../tools/arxiv.ts';
import { noteInput } from '../tools/notes.ts';

const imageInput = z.object({ mimeType: z.enum(['image/png', 'image/jpeg']),
  data: z.string().min(4).max(4 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
const questionInput = z.object({ question: z.string().trim().min(1).max(10_000), image: imageInput.optional() }).strict();
const confirmationInput = z.object({ proposalId: z.uuid(), note: noteInput }).strict();
const CANCELLED = { status: 'stopped', code: 'CANCELLED',
  message: 'Request cancelled. An approved save already committed remains saved; check the tool receipt.' } satisfies AgentResult;
const TTL = 30 * 60_000;
type Agent = Awaited<ReturnType<typeof createResearchAgent>>;
type Run = { id: string; controller: AbortController; agent?: Agent; busy: boolean; closed: boolean;
  latest?: AgentResult; operation?: Promise<void> };
type Session = { id: string; csrf: string; expires: number; runs: Map<string, Run> };
class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}
async function body(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') throw new HttpError(415, 'Use application/json.');
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0; let rejected = false;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024 + 32_768) {
        if (!rejected) { rejected = true; reject(new HttpError(413, 'Image/request is too large (maximum image: 3 MiB).')); }
      } else if (!rejected) chunks.push(chunk);
    });
    request.on('end', () => {
      if (rejected) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Invalid JSON request.')); }
    });
    request.on('error', () => reject(new HttpError(400, 'Request interrupted.')));
  });
}

// Local, single-process application. All model/MCP/approval state stays here.
export function createWebApp(options: {
  databasePath: string; generate?: Generate; search?: ReturnType<typeof createArxivSearch>;
}) {
  const sessions = new Map<string, Session>();
  let origin = ''; let active = 0; let shuttingDown = false;
  const assets: Record<string, { path: URL; type: string }> = {
    '/': { path: new URL('../../../client/index.html', import.meta.url), type: 'text/html' },
    '/src/app.js': { path: new URL('../../../client/src/app.js', import.meta.url), type: 'text/javascript' },
    '/src/styles.css': { path: new URL('../../../client/src/styles.css', import.meta.url), type: 'text/css' },
  };

  async function dispose(run: Run) {
    if (run.agent && !run.closed && !run.busy) { run.closed = true; await run.agent.close(); }
  }
  function expire(session: Session) {
    sessions.delete(session.id);
    for (const run of session.runs.values()) { run.controller.abort(); if (!run.busy) void dispose(run); }
  }
  const cleanup = setInterval(() => {
    for (const session of sessions.values()) if (session.expires < Date.now()) expire(session);
  }, 60_000);
  cleanup.unref();

  function getSession(request: IncomingMessage): Session {
    const id = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('vra_session='))?.slice(12);
    const session = id ? sessions.get(id) : undefined;
    if (!session || session.expires < Date.now()) { if (session) expire(session); throw new HttpError(401, 'Session expired. Reload the page.'); }
    session.expires = Date.now() + TTL;
    return session;
  }

  async function stream(response: ServerResponse, run: Run, operation: () => Promise<AgentResult>) {
    const send = (event: AgentEvent) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.writableLength > 1024 * 1024) { run.controller.abort(); response.destroy(); return; }
      response.write(JSON.stringify(event) + '\n');
    };
    // Each operation installs its current stream sink. No events are fabricated.
    sinks.set(run.id, send);
    run.busy = true; active++;
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
    response.flushHeaders(); send({ event: 'run_started', runId: run.id });
    response.on('close', () => { if (!response.writableFinished) run.controller.abort(); });
    try { run.latest = await operation(); }
    catch {
      run.latest = run.controller.signal.aborted ? CANCELLED : {
        status: 'stopped', code: 'REQUEST_FAILED', message: 'The request could not finish. Check the tool receipts before attempting another save.',
      };
    } finally {
      if (run.controller.signal.aborted && run.latest?.status === 'approval_required') run.latest = CANCELLED;
      run.busy = false; active--; sinks.delete(run.id);
      send({ event: 'run_result', runId: run.id, result: run.latest });
      response.end();
      if (run.latest?.status !== 'approval_required' || run.controller.signal.aborted) await dispose(run);
    }
  }
  const sinks = new Map<string, (event: AgentEvent) => void>();

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      if (shuttingDown) throw new HttpError(503, 'Server is shutting down.');
      if (request.headers.host !== new URL(origin).host) throw new HttpError(403, 'Unrecognized host. Open the exact local URL shown by the server.');
      const path = new URL(request.url ?? '/', origin).pathname;
      if (request.method === 'GET' && assets[path]) {
        response.writeHead(200, { 'Content-Type': assets[path].type + '; charset=utf-8' });
        response.end(await readFile(assets[path].path)); return;
      }
      if (request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin && request.headers.origin !== origin)) throw new HttpError(403, 'Cross-origin request denied.');
      if (path === '/api/session' && request.method === 'GET') {
        let session: Session | undefined;
        try { session = getSession(request); } catch { /* Bootstrap a new local browser session. */ }
        if (!session) {
          for (const s of sessions.values()) if (s.expires < Date.now()) expire(s);
          if (sessions.size >= 32) throw new HttpError(429, 'Too many browser sessions. Close unused sessions and try later.');
          session = { id: randomUUID(), csrf: randomUUID(), expires: Date.now() + TTL, runs: new Map() };
          sessions.set(session.id, session);
          response.setHeader('Set-Cookie', `vra_session=${session.id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800`);
        }
        json(response, 200, { csrfToken: session.csrf, providerConfigured: !!options.generate }); return;
      }
      if (request.method !== 'POST' || !path.startsWith('/api/')) throw new HttpError(404, 'Not found.');
      const session = getSession(request);
      if (request.headers.origin !== origin || request.headers['x-csrf-token'] !== session.csrf) throw new HttpError(403, 'Origin or CSRF token check failed. Reload the page.');
      const input = await body(request);
      if (path === '/api/runs') {
        if (!options.generate) throw new HttpError(503, 'Gemini is not configured in the server terminal.');
        const parsed = questionInput.safeParse(input);
        if (!parsed.success) throw new HttpError(400, 'Provide a question and an optional PNG/JPEG image up to 3 MiB.');
        if ([...session.runs.values()].some((r) => r.busy || r.latest?.status === 'approval_required')) throw new HttpError(409, 'Finish or cancel the current request first.');
        if (active >= 2) throw new HttpError(429, 'The local assistant is busy. Wait before trying again.');
        while (session.runs.size >= 5) session.runs.delete(session.runs.keys().next().value!);
        const run: Run = { id: randomUUID(), controller: new AbortController(), busy: true, closed: false };
        session.runs.set(run.id, run);
        run.operation = stream(response, run, async () => {
          run.agent = await createResearchAgent({ databasePath: options.databasePath,
            generate: options.generate!, search: options.search, signal: run.controller.signal,
            emit: (event) => sinks.get(run.id)?.(event),
          });
          return run.agent.run(parsed.data);
        });
        await run.operation; return;
      }
      const route = path.match(/^\/api\/runs\/([0-9a-f-]{36})\/(confirm|cancel)$/);
      const run = route ? session.runs.get(route[1]!) : undefined;
      if (!run || !route) throw new HttpError(404, 'Request not found in this session.');
      if (route[2] === 'cancel') {
        if (!z.object({}).strict().safeParse(input).success) throw new HttpError(400, 'Invalid cancellation request.');
        run.controller.abort();
        if (!run.busy) { run.latest = CANCELLED; await dispose(run); }
        json(response, 202, { status: 'cancelled', message: CANCELLED.message }); return;
      }
      const parsed = confirmationInput.safeParse(input);
      if (!parsed.success) throw new HttpError(400, 'Invalid note confirmation.');
      if (run.busy || run.closed || run.latest?.status !== 'approval_required') throw new HttpError(409, 'This proposal is no longer awaiting confirmation. No repeat save was started.');
      if (run.latest.proposalId !== parsed.data.proposalId || JSON.stringify(run.latest.note) !== JSON.stringify(parsed.data.note)) throw new HttpError(409, 'Note content changed. Confirm the exact displayed proposal.');
      if (active >= 2) throw new HttpError(429, 'The local assistant is busy. The proposal is still pending.');
      run.operation = stream(response, run, () => run.agent!.confirm(parsed.data.proposalId, parsed.data.note));
      await run.operation;
    } catch (error) {
      if (!response.headersSent) json(response, error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : 'The server could not complete this request.' });
      else if (!response.writableEnded) response.end();
    }
  });
  server.requestTimeout = 15_000; server.headersTimeout = 10_000; server.keepAliveTimeout = 5000; server.maxHeadersCount = 100;
  return {
    async listen(port = 3000) {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Unable to open local listener.');
      origin = `http://127.0.0.1:${address.port}`; return origin;
    },
    async close() {
      shuttingDown = true; clearInterval(cleanup);
      for (const session of sessions.values()) for (const run of session.runs.values()) run.controller.abort();
      await Promise.allSettled([...sessions.values()].flatMap((s) => [...s.runs.values()].flatMap((r) => r.operation ? [r.operation] : [])));
      for (const session of sessions.values()) for (const run of session.runs.values()) await dispose(run);
      server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
      sessions.clear();
    },
  };
}
