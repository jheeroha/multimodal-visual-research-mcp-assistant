import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { request as httpRequest } from 'node:http';
import { createWebApp } from '../src/http/app.ts';
import type { Generate } from '../src/agent/research-agent.ts';
import { ArxivError } from '../src/tools/arxiv.ts';

// Scripted model + controlled services, actual HTTP/MCP/SQLite. No real provider.
const generate: Generate = async ({ contents, systemInstruction }) => {
  const result = contents.at(-1)?.parts?.[0]?.functionResponse?.response;
  if (result) return { content: { role: 'model', parts: [{ text: result.saved ? 'Saved the approved note.' : result.error ? 'The search failed.' : 'Search returned records or no matches.' }] } };
  const question = contents[0]!.parts![0]!.text!;
  if (question === 'rate limit') throw Object.assign(new Error('Synthetic provider error'), { status: 429 });
  if (question.startsWith('search')) return { content: { role: 'model', parts: [{ functionCall: {
    id: 'http-search', name: 'search_papers', args: { query: question },
  } }] } };
  if (question === 'note') return { content: { role: 'model', parts: [{ functionCall: {
    id: 'http-save', name: 'save_research_note', args: {
      requestId: systemInstruction.match(/requestId ([0-9a-f-]{36})/)![1], title: 'Synthetic HTTP note', body: '<script>untrusted text</script>', sourceUrls: [],
    },
  } }] } };
  return { content: { role: 'model', parts: [{ text: 'Image/question received.' }] } };
};
const empty = { source: 'arxiv' as const, query: 'synthetic', totalResults: 0, papers: [],
  retrievedAt: new Date().toISOString(), contentScope: 'metadata_and_abstracts' as const };

async function setup(t: { after: (fn: () => Promise<void>) => void }, model = generate) {
  const directory = mkdtempSync(join(tmpdir(), 'research-http-test-'));
  const path = join(directory, 'notes.sqlite');
  const app = createWebApp({ databasePath: path, generate: model, search: async (input) => {
    if ((input as { query: string }).query.includes('failure')) throw new ArxivError('SERVICE_ERROR', 'Synthetic service failure.');
    return empty;
  } });
  const origin = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(directory, { recursive: true, force: true }); });
  const session = async () => {
    const response = await fetch(origin + '/api/session');
    const data = await response.json() as { csrfToken: string };
    return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrf: data.csrfToken };
  };
  type Session = Awaited<ReturnType<typeof session>>;
  const post = (s: Session, url: string, body: unknown, headers: Record<string, string> = {}) => fetch(origin + url, {
    method: 'POST', headers: { Cookie: s.cookie, Origin: origin, 'X-CSRF-Token': s.csrf, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { path, origin, session, post };
}
async function events(response: Response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /ndjson/);
  return (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
}

test('serves real browser assets with restrictive headers; rejects private paths and cross-origin access', async (t) => {
  const { origin, session, post } = await setup(t);
  const home = await fetch(origin);
  assert.equal(home.status, 200); assert.match(await home.text(), /Visual Research/i);
  assert.equal((await fetch(origin, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
  assert.match(home.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(origin + '/src/app.js')).status, 200);
  assert.equal((await fetch(origin + '/src/styles.css')).status, 200);
  assert.equal((await fetch(origin + '/.env')).status, 404);
  assert.equal((await fetch(origin + '/api/session', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(origin + '/api/session', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const boot = await fetch(origin + '/api/session');
  assert.match(boot.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
  const s = await session();
  assert.equal((await post(s, '/api/runs', { question: 'hello' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(s, '/api/runs', { question: 'hello' }, { 'X-CSRF-Token': 'forged' })).status, 403);
  const hostStatus = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(origin + '/api/session', { headers: { Host: 'evil.example' } }, (response) => {
      response.resume(); resolve(response.statusCode!);
    });
    request.on('error', reject); request.end();
  });
  assert.equal(hostStatus, 403);
});

test('exact note confirmation is session-owned, rejects modifications and prevents duplicate saves', async (t) => {
  const { path, session, post } = await setup(t); const owner = await session(); const stranger = await session();
  const proposed = await events(await post(owner, '/api/runs', { question: 'note' }));
  const { runId, result } = proposed.at(-1);
  assert.equal(result.status, 'approval_required'); assert.equal(existsSync(path), false);
  assert.ok(!proposed.some((e) => e.event === 'tool_start'));
  const url = `/api/runs/${runId}/confirm`;
  assert.equal((await post(stranger, url, result)).status, 404);
  assert.equal((await post(owner, url, result)).status, 400); // Owner's extra status field is rejected too.
  const input = { proposalId: result.proposalId, note: result.note };
  assert.equal((await post(stranger, url, input)).status, 404);
  assert.equal((await post(owner, url, { ...input, note: { ...input.note, body: 'changed' } })).status, 409);
  assert.equal(existsSync(path), false);
  const saved = await events(await post(owner, url, input));
  const receipt = saved.find((e) => e.event === 'tool_end' && e.output.saved);
  assert.equal(receipt.output.created, true); assert.equal(typeof receipt.elapsedMs, 'number');
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM research_notes').get()!.n, 1);
    assert.equal(reader.prepare('SELECT id FROM research_notes').get()!.id, receipt.output.note.id);
  } finally { reader.close(); }
  assert.equal((await post(owner, url, input)).status, 409);
});

test('cancelled proposal cannot later be confirmed and never opens storage', async (t) => {
  const { path, session, post } = await setup(t); const s = await session();
  const proposed = (await events(await post(s, '/api/runs', { question: 'note' }))).at(-1);
  assert.equal((await post(s, `/api/runs/${proposed.runId}/cancel`, {})).status, 202);
  assert.equal((await post(s, `/api/runs/${proposed.runId}/confirm`, { proposalId: proposed.result.proposalId, note: proposed.result.note })).status, 409);
  assert.equal(existsSync(path), false);
});

test('actual stream arrives before model completion; cancellation prevents late tool requests', async (t) => {
  let release: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let completed = false;
  const model: Generate = async (input) => { await hold; completed = true; return generate({ ...input, contents: [{ role: 'user', parts: [{ text: 'note' }] }] }); };
  const { path, session, post } = await setup(t, model); const s = await session();
  const response = await post(s, '/api/runs', { question: 'wait' });
  const reader = response.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  const runId = JSON.parse(first.split('\n')[0]!).runId;
  assert.equal(completed, false); assert.ok(runId);
  assert.equal((await post(s, '/api/runs', { question: 'duplicate while busy' })).status, 409);
  assert.equal((await post(s, `/api/runs/${runId}/cancel`, {})).status, 202);
  let rest = '';
  for (;;) { const chunk = await reader.read(); if (chunk.done) break; rest += new TextDecoder().decode(chunk.value); }
  assert.match(rest, /CANCELLED/);
  release!(); await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(existsSync(path), false); assert.doesNotMatch(rest, /tool_start/);
});

test('rejects invalid/oversized inputs before provider calls and reports rate limits without retry', async (t) => {
  let calls = 0;
  const { session, post, path } = await setup(t, async (input) => { calls++; return generate(input); });
  const s = await session();
  assert.equal((await post(s, '/api/runs', { question: '' })).status, 400);
  assert.equal((await post(s, '/api/runs', { question: 'hello', authorized: true })).status, 400);
  assert.equal((await post(s, '/api/runs', { question: 'hello' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(s, '/api/runs', { question: 'x'.repeat(5 * 1024 * 1024) })).status, 413);
  assert.equal(calls, 0);
  const limited = await events(await post(s, '/api/runs', { question: 'rate limit' }));
  assert.equal(limited.at(-1).result.code, 'RATE_LIMITED');
  assert.ok(limited.some((e) => e.event === 'model_error' && e.httpStatus === 429));
  assert.equal(calls, 1); assert.equal(existsSync(path), false);
});

test('controlled empty and operational tool errors remain distinct through HTTP and real MCP', async (t) => {
  const { session, post } = await setup(t); const s = await session();
  const emptyEvents = await events(await post(s, '/api/runs', { question: 'search empty' }));
  const emptyResult = emptyEvents.find((e) => e.event === 'tool_end');
  assert.equal(emptyResult.isError, false); assert.deepEqual(emptyResult.output.papers, []);
  const failedEvents = await events(await post(s, '/api/runs', { question: 'search failure' }));
  assert.equal(failedEvents.find((e) => e.event === 'tool_end').isError, true);
  assert.match(JSON.stringify(failedEvents), /SERVICE_ERROR/);
});
