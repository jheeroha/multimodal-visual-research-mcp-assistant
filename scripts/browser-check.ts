import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createWebApp } from '../server/src/http/app.ts';
import type { Generate } from '../server/src/agent/research-agent.ts';
import { ArxivError } from '../server/src/tools/arxiv.ts';

// Real headless Edge browser; default responses are explicitly SCRIPTED.
// --live uses the owner's already-running server and isolated test database.
const live = process.argv.includes('--live');
const started = performance.now();
const directory = mkdtempSync(join(tmpdir(), 'vra-browser-check-'));
const results = fileURLToPath(new URL('../results/', import.meta.url)); mkdirSync(results, { recursive: true });
const label = new Date().toISOString().replaceAll(':', '-');
const evidence = join(results, `browser-${live ? 'live' : 'controlled'}-${label}.json`);
const databasePath = join(directory, 'notes.sqlite');
const empty = { source: 'arxiv' as const, query: 'synthetic', totalResults: 0, papers: [], retrievedAt: new Date().toISOString(), contentScope: 'metadata_and_abstracts' as const };
const fakeGenerate: Generate = async ({ contents, systemInstruction, signal }) => {
  const response = contents.at(-1)?.parts?.[0]?.functionResponse?.response;
  if (response) return { content: { role: 'model', parts: [{ text: response.saved ? 'Saved the confirmed test note.' : response.error ? 'Search service failed.' : (response.papers as unknown[])?.length ? 'Synthetic paper retrieved.' : 'No matching papers.' }] } };
  const q = contents[0]!.parts![0]!.text!;
  if (q === 'rate limit') throw Object.assign(new Error('Synthetic rate limit'), { status: 429 });
  if (q === 'provider forbidden') throw Object.assign(new Error('Synthetic provider detail'), { status: 403 });
  if (q.startsWith('search')) return { content: { role: 'model', parts: [{ functionCall: { name: 'search_papers', id: 'browser-search', args: { query: q } } }] } };
  if (q.startsWith('note')) return { content: { role: 'model', parts: [{ functionCall: { name: 'save_research_note', id: 'browser-note', args: {
    requestId: systemInstruction.match(/requestId ([0-9a-f-]{36})/)![1], title: 'Synthetic browser note', body: '<script>window.__xss=1</script>', sourceUrls: [],
  } } }] } };
  if (q === 'stall') await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
  assert.ok(contents[0]!.parts!.some((part) => part.inlineData?.mimeType === 'image/png'));
  const text = [
    '## Sample identifier',
    '',
    '- **Label:** `LAB-742`',
    '- <em>Literal model text</em>',
    '',
    '3. [Safe reference](https://example.com/fixture)',
    '4. [Blocked reference](javascript:example)',
    '',
    '```',
    '**Code stays literal**',
    '```',
  ].join('\n');
  return { content: { role: 'model', parts: [{ text }] } };
};
const app = live ? undefined : createWebApp({ databasePath, generate: fakeGenerate, search: async (input) => {
  const q = (input as { query: string }).query;
  if (q.includes('failure')) throw new ArxivError('SERVICE_ERROR', 'Synthetic service error.');
  return q.includes('empty') ? empty : { ...empty, totalResults: 1, papers: [{ id: 'synthetic',
    title: '<img src=x onerror="window.__xss=1"> Synthetic fixture', authors: ['Test fixture'],
    published: '2026-01-01T00:00:00Z', abstract: 'Synthetic browser-test abstract.', url: 'https://arxiv.org/abs/1706.03762',
  }] };
} });
const origin = app ? await app.listen(0) : 'http://127.0.0.1:3000';
const browserPath = process.env.BROWSER_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const profile = join(directory, 'profile');
const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
let browserLog = '';
browser.stderr?.on('data', (chunk) => { browserLog = (browserLog + String(chunk)).slice(-4000); });
let socket: WebSocket | undefined; let sequence = 0;
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
const report: Record<string, unknown> = { mode: live ? 'LIVE_GEMINI_BROWSER' : 'SCRIPTED_PROVIDER_REAL_BROWSER_HTTP_MCP_SQLITE', checks: [] };
const checks = report.checks as string[];
let spawnError: Error | undefined; browser.on('error', (e) => { spawnError = e; });
async function until<T>(fn: () => T | Promise<T>, timeout = 15_000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (spawnError) throw spawnError; const value = await fn(); if (value) return value; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('Browser check timed out.');
}
function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser command timed out: ${method}`)); }, 15_000);
    pending.set(id, { resolve, reject, timer }); socket!.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression: string) {
  const result = await rpc('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (result.exceptionDetails) throw new Error('Browser evaluation failed.');
  return result.result.value;
}
async function wait(expression: string, timeout = 60_000) { return until(() => evaluate(expression), timeout); }
async function ask(question: string) {
  await wait("!document.getElementById('submit-question').disabled");
  await evaluate(`document.getElementById('question').value=${JSON.stringify(question)};document.getElementById('question-form').requestSubmit();true`);
}
async function screenshot(name: string) {
  const result = await rpc('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join(results, `browser-${name}-${label}.png`), Buffer.from(result.data, 'base64'));
}
try {
  report.stage = 'launch';
  const portFile = join(profile, 'DevToolsActivePort');
  await until(() => existsSync(portFile), 30_000);
  report.stage = 'debugger';
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const page = pages.find((target) => target.type === 'page');
  assert.ok(page, 'A browser page target must be available.');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => { socket!.addEventListener('open', () => resolve(), { once: true }); socket!.addEventListener('error', () => reject(new Error('Browser debugger unavailable.')), { once: true }); });
  socket.addEventListener('message', (message) => {
    const data = JSON.parse(String(message.data)); const request = pending.get(data.id);
    if (!request) return; clearTimeout(request.timer); pending.delete(data.id);
    if (data.error) request.reject(new Error(data.error.message)); else request.resolve(data.result);
  });
  await rpc('Page.enable');
  await rpc('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__observedEvents=[];window.__browserErrors=[];
    window.addEventListener('error',()=>window.__browserErrors.push('page_error'));
    const originalFetch=window.fetch;
    window.fetch=async (...args)=>{const r=await originalFetch(...args);
      if(String(args[0]).startsWith('/api/runs') && (r.headers.get('content-type')||'').includes('ndjson'))
        r.clone().text().then(text=>{for(const line of text.trim().split('\\n'))if(line)window.__observedEvents.push(JSON.parse(line));}).catch(()=>{});
      return r;};` });
  await rpc('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1000, deviceScaleFactor: 1, mobile: false });
  report.navigation = await rpc('Page.navigate', { url: origin });
  report.stage = 'page_bootstrap';
  await wait("document.getElementById('submit-question') && !document.getElementById('submit-question').disabled");
  await screenshot('desktop'); checks.push('page/session bootstrap and desktop render');
  const document = await rpc('DOM.getDocument');
  const input = await rpc('DOM.querySelector', { nodeId: document.root.nodeId, selector: '#image-input' });
  await rpc('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [fileURLToPath(new URL('../experiments/phase0/fixtures/LAB-742.png', import.meta.url))] });
  await wait("!document.getElementById('image-preview').hidden && !document.getElementById('submit-question').disabled");
  await evaluate("window.__fixtureFile=document.getElementById('image-input').files[0];true");
  await ask(live ? 'Read the sample identifier in this image. Reply only with that identifier. No tool is needed.' : 'image check');
  await wait("document.getElementById('answer').textContent.includes('LAB-742') && !document.body.classList.contains('is-working')");
  checks.push('real file upload, question and displayed answer');
  if (!live) {
    assert.equal(await evaluate("document.querySelector('#answer h3')?.textContent"), 'Sample identifier');
    assert.equal(await evaluate("document.querySelector('#answer ul li strong')?.textContent"), 'Label:');
    assert.equal(await evaluate("document.querySelector('#answer code')?.textContent"), 'LAB-742');
    assert.equal(await evaluate("document.querySelector('#answer ol')?.start"), 3);
    assert.equal(await evaluate("document.querySelector('#answer pre')?.textContent"), '**Code stays literal**');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#answer a'), a => a.href)"), ['https://example.com/fixture']);
    assert.equal(await evaluate("document.querySelector('#answer em') === null && document.getElementById('answer').textContent.includes('<em>Literal model text</em>')"), true);
    checks.push('formatted assistant reply with inert HTML and HTTPS-only links');
  }
  await evaluate("document.getElementById('remove-image').click();const d=new DataTransfer();d.items.add(window.__fixtureFile);document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d}));true");
  await wait("!document.getElementById('image-preview').hidden && !document.getElementById('submit-question').disabled");
  checks.push('browser paste-handler via synthetic clipboard event');
  if (!live) {
    await ask('search fixture'); await wait("!document.getElementById('sources-panel').hidden && !document.body.classList.contains('is-working')");
    assert.equal(await evaluate("document.querySelectorAll('#sources img').length"), 0);
    checks.push('real MCP search trace/source UI with labeled synthetic service');
  }
  await ask(live ? 'Find one actual arXiv paper using ti:"Attention Is All You Need". Then propose a synthetic research note summarizing its returned abstract, with the actual source URL. Use the title Synthetic browser acceptance. Wait for host confirmation before saving.' : 'note confirm');
  await wait("!document.getElementById('note-review').hidden && !document.body.classList.contains('is-working')");
  assert.equal(await evaluate("document.getElementById('save-receipt').hidden"), true);
  assert.equal(await evaluate("document.querySelectorAll('#note-body script').length"), 0);
  await screenshot('proposal'); checks.push('exact visible proposal; no premature save receipt; text rendered safely');
  await evaluate("document.getElementById('confirm-note').click();true");
  await wait("!document.getElementById('save-receipt').hidden && !document.body.classList.contains('is-working')");
  report.receipt = await evaluate("document.getElementById('receipt-details').textContent");
  checks.push('explicit UI confirmation and actual MCP/SQLite receipt');
  await ask(live ? 'Propose a synthetic note titled Cancel this test with body This note must not be persisted until confirmed. Wait for confirmation.' : 'note cancel');
  await wait("!document.getElementById('note-review').hidden && !document.body.classList.contains('is-working')");
  await evaluate("document.getElementById('cancel-note').click();true");
  await wait("document.getElementById('note-review').hidden && !document.getElementById('submit-question').disabled");
  checks.push('explicit UI cancellation restores usable form');
  if (!live) {
    for (const q of ['search empty', 'search failure', 'provider forbidden', 'rate limit']) {
      await ask(q); await wait("!document.body.classList.contains('is-working') && !document.getElementById('submit-question').disabled");
      if (q === 'rate limit') assert.match(await evaluate("document.getElementById('status').textContent"), /rate limit|wait/i);
      if (q === 'provider forbidden') {
        const activity = await evaluate("document.getElementById('trace').textContent");
        assert.match(activity, /Gemini returned HTTP 403/);
        assert.doesNotMatch(activity, /Synthetic provider detail/);
        checks.push('provider HTTP status is visible without exposing the raw error');
      }
    }
    assert.equal(await evaluate('window.__xss'), undefined);
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    try { assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM research_notes').get()!.n, 1); report.independentSqlReadback = { ...reader.prepare('SELECT id,title,body FROM research_notes').get()! }; }
    finally { reader.close(); }
    checks.push('controlled empty/error/429 UI; no injection execution; independent SQL count one');
  }
  await rpc('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await screenshot('mobile'); checks.push('mobile viewport without horizontal overflow');
  await new Promise((r) => setTimeout(r, 100));
  report.events = await evaluate('window.__observedEvents');
  report.browserErrors = await evaluate('window.__browserErrors');
  assert.deepEqual(report.browserErrors, []);
  const events = report.events as Record<string, any>[];
  const ends = events.filter((event) => event.event === 'tool_end');
  for (const name of ['search_papers', 'save_research_note']) {
    assert.ok(ends.some((event) => event.tool === name && !event.isError), `Missing successful ${name} result.`);
  }
  for (const end of ends) {
    assert.ok(Number.isFinite(end.elapsedMs) && end.elapsedMs >= 0);
    assert.ok(events.some((event) => event.event === 'tool_start' && event.callId === end.callId && event.providerCallId === end.providerCallId));
  }
  if (live) {
    const papers = ends.find((event) => event.tool === 'search_papers' && !event.isError)!.output.papers;
    const saved = ends.find((event) => event.tool === 'save_research_note' && !event.isError)!.output.note;
    assert.ok(papers.some((paper: { url: string }) => saved.sourceUrls.includes(paper.url)));
    assert.equal(ends.filter((event) => event.tool === 'save_research_note').length, 1);
  }
  report.providerReportedTokens = live ? events.filter((event) => event.event === 'model_end').reduce((sum, event) => sum + (event.usage?.totalTokenCount ?? 0), 0) : 'not applicable (scripted provider)';
  checks.push('correlated actual tool events, measured durations and both successful MCP tools');
  report.result = 'PASS';
} catch (error) {
  report.result = 'FAIL'; report.error = error instanceof Error ? error.message : 'Unknown failure';
  report.browserLog = browserLog;
  if (socket?.readyState === WebSocket.OPEN) {
    try {
      report.events = await evaluate('window.__observedEvents');
      report.page = await evaluate("({url:location.href,title:document.title,body:document.body?.innerText.slice(0,500),status:document.getElementById('status')?.textContent})");
      await screenshot('failure');
    } catch {}
  }
  process.exitCode = 1;
} finally {
  report.elapsedMs = Math.round(performance.now() - started);
  writeFileSync(evidence, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ result: report.result, mode: report.mode, checks, error: report.error, evidence }));
  for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Browser closed.')); }
  pending.clear();
  if (socket?.readyState === WebSocket.OPEN) { try { await rpc('Browser.close'); } catch {} }
  socket?.close(); browser.kill();
  if (app) await app.close();
  // Only this fresh test profile/database directory is eligible for cleanup.
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(directory, { recursive: true, force: true }); } catch { console.log('Temporary browser profile may remain locked until Edge exits.'); }
}
