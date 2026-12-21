import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

if (!process.argv.includes('--live')) {
  console.log('Run with --live to make two small public arXiv searches through MCP.');
  process.exit(0);
}
const started = performance.now();
const results = new URL('../results/', import.meta.url);
const evidence = new URL(`search-${new Date().toISOString().replaceAll(':', '-')}.jsonl`, results);
try {
  mkdirSync(results, { recursive: true });
  appendFileSync(evidence, '', { flag: 'wx' });
} catch {
  console.error('STOP: cannot create the local evidence file. Check project write access or run with an approved execution path.');
  process.exit(1);
}
function record(event: Record<string, unknown>) {
  const line = JSON.stringify(event);
  appendFileSync(evidence, line + '\n'); console.log(line);
}
const client = new Client({ name: 'live-paper-search-check', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../experiments/phase0/server.ts', import.meta.url))],
  stderr: 'inherit',
});
async function call(inputs: Record<string, unknown>, callId: string) {
  const start = performance.now();
  record({ event: 'tool_start', tool: 'search_papers', callId, inputs, sourceMode: 'live_arxiv' });
  const result = await client.callTool({ name: 'search_papers', arguments: inputs }, { timeout: 20000 });
  const text = result.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
  record({ event: 'tool_end', tool: 'search_papers', callId, output: text,
    isError: result.isError === true, elapsedMs: Math.round(performance.now() - start) });
  return { result, text };
}
try {
  await client.connect(transport, { timeout: 10000 });
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === 'search_papers'));
  record({ check: 'live_search_discovery', result: 'PASS', tools: tools.map((tool) => tool.name) });
  const invalid = await call({ query: '', maxResults: 99 }, 'search-invalid');
  assert.equal(invalid.result.isError, true);
  record({ check: 'live_server_input_rejection', result: 'PASS' });

  const found = await call({ query: 'all:attention', maxResults: 3 }, 'search-found');
  assert.notEqual(found.result.isError, true, found.text);
  const data = JSON.parse(found.text);
  assert.equal(data.source, 'arxiv');
  assert.equal(data.contentScope, 'metadata_and_abstracts');
  assert.ok(data.totalResults >= data.papers.length);
  assert.ok(data.papers.length > 0 && data.papers.length <= 3);
  for (const paper of data.papers) {
    assert.ok(paper.title.length && paper.abstract.length && paper.authors.length);
    assert.equal(new URL(paper.url).hostname, 'arxiv.org');
  }
  record({ check: 'real_paper_search', result: 'PASS', count: data.papers.length });

  const missing = await call({ query: `all:"mcpcheck${randomUUID().replaceAll('-', '')}"`, maxResults: 1 }, 'search-empty');
  assert.notEqual(missing.result.isError, true, missing.text);
  const empty = JSON.parse(missing.text);
  assert.equal(empty.totalResults, 0);
  assert.deepEqual(empty.papers, []);
  record({ check: 'live_empty_search', result: 'PASS' });
  record({ check: 'live_search_suite', result: 'PASS', elapsedMs: Math.round(performance.now() - started) });
} catch (error) {
  record({ check: 'live_search_suite', result: 'FAIL',
    errorType: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : 'Unknown failure',
    elapsedMs: Math.round(performance.now() - started) });
  process.exitCode = 1;
} finally {
  await client.close(); await transport.close();
  console.log(`Evidence file: ${fileURLToPath(evidence)}`);
}
