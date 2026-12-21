import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { McpServer } from '@modelcontextprotocol/server';
import { NoteApprovals, NoteError, saveResearchNote } from '../src/tools/notes.ts';
import { registerResearchNotes } from '../src/mcp/note-tool.ts';

const sample = () => ({
  requestId: randomUUID(), title: 'Synthetic attention note',
  body: "A test note; SQL-like text stays data: '); DROP TABLE research_notes; --",
  sourceUrls: ['https://arxiv.org/abs/1706.03762'],
});
const hasCode = (code: string) => (error: unknown) => error instanceof NoteError && error.code === code;

function fixture(t: { after: (fn: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'research-notes-test-'));
  // Only remove this freshly generated isolated directory, never a supplied path.
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return { directory, path: join(directory, 'notes.sqlite'), approvals: new NoteApprovals() };
}

function output(result: CallToolResult) {
  const text = result.content.find((block) => block.type === 'text');
  assert.ok(text && text.type === 'text');
  return JSON.parse(text.text);
}

test('saves exact content, independently reads SQL and persists across process restart', (t) => {
  const { path, approvals } = fixture(t);
  const input = sample();
  approvals.approve(input);
  const saved = saveResearchNote(path, input, approvals);
  assert.equal(saved.saved, true);
  assert.equal(saved.created, true);
  assert.match(saved.note.id, /^[0-9a-f-]{36}$/);
  assert.ok(Number.isFinite(Date.parse(saved.note.createdAt)));

  // Independent read-only connection, not a read method from our implementation.
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = reader.prepare('SELECT * FROM research_notes').all();
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0] }, {
      id: saved.note.id, request_id: input.requestId, title: input.title,
      body: input.body, source_urls: JSON.stringify(input.sourceUrls), created_at: saved.note.createdAt,
    });
  } finally { reader.close(); }

  // Fresh process, fresh approval registry, same file. No shared connection/cache.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { NoteApprovals, saveResearchNote } from ${JSON.stringify(new URL('../src/tools/notes.ts', import.meta.url).href)};
    const input = JSON.parse(process.argv[2]);
    const approvals = new NoteApprovals(); approvals.approve(input);
    console.log(JSON.stringify(saveResearchNote(process.argv[1], input, approvals)));
  `, path, JSON.stringify(input)], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const retried = JSON.parse(child.stdout);
  assert.equal(retried.created, false);
  assert.deepEqual(retried.note, saved.note);
});

test('retry returns same record; conflicting key never overwrites; new key creates a note', (t) => {
  const { path, approvals } = fixture(t);
  const input = sample(); approvals.approve(input);
  const first = saveResearchNote(path, input, approvals);
  assert.deepEqual(saveResearchNote(path, input, approvals), { ...first, created: false });
  const changed = { ...input, body: 'A changed approved note' };
  approvals.approve(changed);
  assert.throws(() => saveResearchNote(path, changed, approvals), hasCode('REQUEST_ID_CONFLICT'));
  const separate = { ...input, requestId: randomUUID() }; approvals.approve(separate);
  const second = saveResearchNote(path, separate, approvals);
  assert.equal(second.created, true);
  assert.notEqual(second.note.id, first.note.id);
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM research_notes').get()!.n, 2);
    assert.equal(reader.prepare('SELECT body FROM research_notes WHERE id = ?').get(first.note.id)!.body, input.body);
  } finally { reader.close(); }
});

test('authorization is exact, session-local, revocable and checked before opening storage', (t) => {
  const { path, approvals } = fixture(t);
  const input = sample();
  assert.throws(() => saveResearchNote(path, input), hasCode('NOT_AUTHORIZED'));
  approvals.approve(input);
  for (const altered of [
    { ...input, title: 'Changed' }, { ...input, body: 'Changed' },
    { ...input, sourceUrls: [] }, { ...input, requestId: randomUUID() },
  ]) assert.throws(() => saveResearchNote(path, altered, approvals), hasCode('NOT_AUTHORIZED'));
  approvals.revoke(input.requestId);
  assert.throws(() => saveResearchNote(path, input, approvals), hasCode('NOT_AUTHORIZED'));
  assert.equal(existsSync(path), false);
});

test('rejects malformed/oversized inputs and model-supplied permission or path fields', (t) => {
  const { path, approvals } = fixture(t);
  const input = sample(); approvals.approve(input);
  for (const invalid of [
    null, {}, { ...input, requestId: 'not-a-uuid' }, { ...input, title: ' ' },
    { ...input, title: 'x'.repeat(201) }, { ...input, body: '' },
    { ...input, body: 'x'.repeat(10_001) }, { ...input, body: 42 },
    { ...input, sourceUrls: Array(6).fill('https://example.org') },
    { ...input, sourceUrls: ['javascript:alert(1)'] },
    { ...input, sourceUrls: ['not-a-url'] },
    { ...input, sourceUrls: ['https://user:pass@example.org'] },
    { ...input, sourceUrls: ['https://example.org/' + 'x'.repeat(2048)] },
    { ...input, authorized: true }, { ...input, databasePath: path },
  ]) assert.throws(() => saveResearchNote(path, invalid, approvals), hasCode('INVALID_INPUT'));
  assert.equal(existsSync(path), false);
});

test('trims input consistently and defaults optional source links', (t) => {
  const { path, approvals } = fixture(t);
  const input = { requestId: randomUUID(), title: '  Test  ', body: '  Synthetic body\n' };
  approvals.approve(input);
  const result = saveResearchNote(path, input, approvals);
  assert.equal(result.note.title, 'Test');
  assert.equal(result.note.body, 'Synthetic body');
  assert.deepEqual(result.note.sourceUrls, []);
  assert.equal(saveResearchNote(path, { ...input, title: 'Test', body: 'Synthetic body' }, approvals).created, false);
});

test('real unavailable/corrupt/locked storage returns safe errors and recovers', (t) => {
  const { directory, path, approvals } = fixture(t);
  const input = sample(); approvals.approve(input);
  for (const unavailable of [directory, join(directory, 'missing', 'notes.sqlite'), ':memory:', '']) {
    assert.throws(() => saveResearchNote(unavailable, input, approvals), hasCode('STORAGE_FAILED'));
  }
  const corrupt = join(directory, 'corrupt.sqlite');
  writeFileSync(corrupt, 'Synthetic non-SQLite file');
  assert.throws(() => saveResearchNote(corrupt, input, approvals), hasCode('STORAGE_FAILED'));
  const first = saveResearchNote(path, input, approvals);
  const locker = new DatabaseSync(path);
  locker.exec('BEGIN EXCLUSIVE');
  try {
    assert.throws(() => saveResearchNote(path, input, approvals), (error: unknown) => {
      assert.ok(error instanceof NoteError);
      assert.equal(error.code, 'STORAGE_FAILED');
      assert.ok(!error.message.includes(directory));
      assert.ok(!error.message.includes(input.body));
      return true;
    });
  } finally { locker.exec('ROLLBACK'); locker.close(); }
  assert.deepEqual(saveResearchNote(path, input, approvals), { ...first, created: false });
});

test('real MCP discovery, approved save, retry, rejection and storage errors', async (t) => {
  const { path, approvals } = fixture(t);
  const input = sample();
  const server = new McpServer({ name: 'notes-test', version: '1.0.0' });
  const client = new Client({ name: 'notes-client', version: '1.0.0' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  registerResearchNotes(server, { databasePath: path, approvals });
  try {
    await server.connect(st); await client.connect(ct);
    const tools = (await client.listTools()).tools;
    assert.deepEqual(tools.map((tool) => tool.name), ['save_research_note']);
    const call = (args: Record<string, unknown>) => client.callTool({ name: 'save_research_note', arguments: args });
    const denied = await call(input);
    assert.equal(denied.isError, true);
    assert.equal(output(denied).error.code, 'NOT_AUTHORIZED');
    assert.equal(existsSync(path), false);
    for (const invalid of [{ ...input, authorized: true }, { ...input, body: '' }]) {
      assert.equal((await call(invalid)).isError, true);
    }
    approvals.approve(input); // Trusted test host, independent of any model output.
    const saved = await call(input);
    assert.notEqual(saved.isError, true);
    assert.equal(output(saved).created, true);
    assert.equal(output(await call(input)).created, false);
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(reader.prepare('SELECT id FROM research_notes').get()!.id, output(saved).note.id);
    } finally { reader.close(); }
    approvals.revoke(input.requestId);
    assert.equal(output(await call(input)).error.code, 'NOT_AUTHORIZED');

    // Hold a real exclusive database lock to exercise the MCP storage error path.
    approvals.approve(input);
    const locker = new DatabaseSync(path);
    locker.exec('BEGIN EXCLUSIVE');
    try {
      const failed = await call(input);
      assert.equal(failed.isError, true);
      assert.equal(output(failed).error.code, 'STORAGE_FAILED');
    } finally { locker.exec('ROLLBACK'); locker.close(); }
  } finally { await client.close(); await server.close(); }
});

test('two independent processes retrying one approved request create one record', async (t) => {
  const { path, approvals } = fixture(t);
  const seed = sample(); approvals.approve(seed);
  saveResearchNote(path, seed, approvals);
  const input = sample();
  const run = () => new Promise<{ created: boolean; note: { id: string } }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { NoteApprovals, saveResearchNote } from ${JSON.stringify(new URL('../src/tools/notes.ts', import.meta.url).href)};
      const input = JSON.parse(process.argv[2]);
      const approvals = new NoteApprovals(); approvals.approve(input);
      console.log(JSON.stringify(saveResearchNote(process.argv[1], input, approvals)));
    `, path, JSON.stringify(input)]);
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(stderr));
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
  assert.equal(results[0]!.note.id, results[1]!.note.id);
  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM research_notes WHERE request_id = ?').get(input.requestId)!.n, 1);
  } finally { reader.close(); }
});

test('original stdio server discovers notes but denies writes without trusted approval', async () => {
  const client = new Client({ name: 'notes-stdio-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../../experiments/phase0/server.ts', import.meta.url))], stderr: 'pipe',
  });
  try {
    await client.connect(transport, { timeout: 10_000 });
    assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(),
      ['lookup_sample', 'save_research_note', 'search_papers']);
    const result = await client.callTool({ name: 'save_research_note', arguments: sample() });
    assert.equal(result.isError, true);
    assert.equal(output(result).error.code, 'NOT_AUTHORIZED');
  } finally { await client.close(); await transport.close(); }
});
