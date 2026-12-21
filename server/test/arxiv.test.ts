import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { ArxivError, createArxivSearch, parseArxivFeed } from '../src/tools/arxiv.ts';
import { registerPaperSearch } from '../src/mcp/paper-tool.ts';

// Synthetic Atom fixtures. These are not live arXiv search evidence.
const entry = `<entry>
  <id>http://arxiv.org/abs/1706.03762v1</id>
  <title> Synthetic research &amp;\n reproducibility </title>
  <summary>A made-up abstract for a deterministic test.</summary>
  <published>2017-06-12T17:57:34Z</published>
  <author><name>Example Author</name></author>
  <author><name>Second Author</name></author>
</entry>`;
const feed = (body: string, total = 1) => `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">
<opensearch:totalResults>${total}</opensearch:totalResults>${body}</feed>`;
const responseFetch = (body: string, status = 200): typeof fetch => async () => new Response(body, { status });
const hasCode = (code: string) => (error: unknown) => error instanceof ArxivError && error.code === code;

test('parses authors, normalized XML text and canonical source links', () => {
  const result = parseArxivFeed(feed(entry), 'all:research', 3);
  assert.equal(result.contentScope, 'metadata_and_abstracts');
  assert.deepEqual(result.papers[0], {
    id: '1706.03762v1', title: 'Synthetic research & reproducibility',
    abstract: 'A made-up abstract for a deterministic test.',
    authors: ['Example Author', 'Second Author'],
    published: '2017-06-12T17:57:34Z', url: 'https://arxiv.org/abs/1706.03762v1',
  });
  assert.equal(result.totalResults, 1);
  assert.equal(parseArxivFeed(feed(entry + entry, 2), 'all:research', 1).papers.length, 1);
});

test('accepts legacy identifiers and single-author feeds', () => {
  const old = entry.replace('1706.03762v1', 'hep-ex/0307015')
    .replace('<author><name>Second Author</name></author>', '');
  const paper = parseArxivFeed(feed(old), 'all:research', 1).papers[0]!;
  assert.equal(paper.url, 'https://arxiv.org/abs/hep-ex/0307015');
  assert.deepEqual(paper.authors, ['Example Author']);
});

test('a successful empty feed returns zero papers without inventing a record', () => {
  assert.deepEqual(parseArxivFeed(feed('', 0), 'all:missing', 3).papers, []);
});

test('API error entries returned with HTTP 200 are errors, not papers or empty success', () => {
  const errorEntry = '<entry><id>http://arxiv.org/api/errors#bad_query</id><title>Error</title></entry>';
  assert.throws(() => parseArxivFeed(feed(errorEntry), 'bad query', 3), hasCode('QUERY_REJECTED'));
});

test('rejects malformed, missing-field, inconsistent and non-arXiv records', () => {
  for (const bad of [
    '<feed>', '<html><body>Service unavailable</body></html>',
    feed(entry.replace('<title> Synthetic research &amp;\n reproducibility </title>', '')),
    feed(entry.replace('http://arxiv.org/abs/', 'https://other.example/abs/')),
    feed(entry.replace('http://arxiv.org/abs/', 'https://arxiv.org:444/abs/')),
    feed('', 1), feed('', 0).replace('>0<', '><'),
  ]) assert.throws(() => parseArxivFeed(bad, 'all:research', 3), hasCode('INVALID_RESPONSE'));
});

test('rejects document entities and oversized responses', () => {
  assert.throws(() => parseArxivFeed('<!DOCTYPE feed [<!ENTITY x "unsafe">]>' + feed('', 0), 'all:research', 3), hasCode('INVALID_RESPONSE'));
  assert.throws(() => parseArxivFeed(' '.repeat(512 * 1024 + 1), 'all:research', 3), hasCode('RESPONSE_TOO_LARGE'));
});

test('validates input before fetching and keeps requests on the fixed arXiv endpoint', async () => {
  let calls = 0;
  const search = createArxivSearch({ minIntervalMs: 0, fetchImpl: async (url, options) => {
    calls++;
    const target = new URL(String(url));
    assert.equal(target.origin, 'https://export.arxiv.org');
    assert.equal(target.pathname, '/api/query');
    assert.equal(target.searchParams.get('search_query'), 'ti:"research & tools"');
    assert.equal(target.searchParams.get('max_results'), '2');
    assert.equal(options?.redirect, 'error');
    return new Response(feed(entry));
  } });
  for (const input of [
    { query: '' }, { query: 'x'.repeat(201) }, { query: 'all:research', maxResults: 6 },
    { query: 'all:research', maxResults: 1.5 }, { query: 'all:research', endpoint: 'https://other.example' },
  ]) await assert.rejects(search(input));
  assert.equal(calls, 0);
  await search({ query: '  ti:"research & tools"  ', maxResults: 2 });
  assert.equal(calls, 1);
});

test('maps HTTP 429, HTTP 503 and network errors without automatic retries', async () => {
  for (const [status, code] of [[429, 'RATE_LIMITED'], [503, 'SERVICE_ERROR']] as const) {
    let calls = 0;
    const search = createArxivSearch({ minIntervalMs: 0, fetchImpl: async () => {
      calls++; return new Response('unavailable', { status });
    } });
    await assert.rejects(search({ query: 'all:research' }), hasCode(code));
    assert.equal(calls, 1);
  }
  const search = createArxivSearch({ minIntervalMs: 0, fetchImpl: async () => { throw new TypeError('fixture network error'); } });
  await assert.rejects(search({ query: 'all:research' }), hasCode('UNAVAILABLE'));
});

test('request timeout aborts an unresponsive fetch', async () => {
  const search = createArxivSearch({ timeoutMs: 15, minIntervalMs: 0,
    fetchImpl: async (_url, options) => new Promise<Response>((_resolve, reject) => {
      const keeper = setTimeout(() => reject(new Error('Test timeout did not abort')), 1000);
      options?.signal?.addEventListener('abort', () => {
        clearTimeout(keeper); reject(options.signal?.reason);
      }, { once: true });
    }),
  });
  await assert.rejects(search({ query: 'all:research' }), hasCode('TIMEOUT'));
});

test('stream reading enforces the response-size limit', async () => {
  const search = createArxivSearch({ minIntervalMs: 0,
    fetchImpl: responseFetch(' '.repeat(512 * 1024 + 1)),
  });
  await assert.rejects(search({ query: 'all:research' }), hasCode('RESPONSE_TOO_LARGE'));
});

test('serializes calls, spaces starts and recovers the queue after a failed request', async () => {
  const starts: number[] = [];
  let active = 0;
  const search = createArxivSearch({ minIntervalMs: 20, fetchImpl: async () => {
    assert.equal(active, 0); active++;
    starts.push(performance.now());
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (starts.length === 1) throw new Error('Fixture first request fails');
    return new Response(feed('', 0));
  } });
  const results = await Promise.allSettled([
    search({ query: 'all:first' }), search({ query: 'all:second' }), search({ query: 'all:third' }),
  ]);
  assert.deepEqual(results.map((result) => result.status), ['rejected', 'fulfilled', 'fulfilled']);
  assert.ok(starts[1]! - starts[0]! >= 20);
  assert.ok(starts[2]! - starts[1]! >= 20);
});

test('real MCP messages preserve empty success, tool errors and invalid-input rejection', async () => {
  let serviceCalls = 0;
  const server = new McpServer({ name: 'paper-tool-fixture', version: '0.1.0' });
  const client = new Client({ name: 'paper-tool-test', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  registerPaperSearch(server, createArxivSearch({ minIntervalMs: 0, fetchImpl: async () => {
    serviceCalls++;
    return serviceCalls === 1 ? new Response(feed('', 0)) : new Response('unavailable', { status: 503 });
  } }));
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name), ['search_papers']);
    const invalid = await client.callTool({ name: 'search_papers', arguments: { query: '', maxResults: 99 } });
    assert.equal(invalid.isError, true);
    assert.equal(serviceCalls, 0);
    const empty = await client.callTool({ name: 'search_papers', arguments: { query: 'all:empty' } });
    assert.notEqual(empty.isError, true);
    const emptyText = empty.content.find((block) => block.type === 'text');
    assert.ok(emptyText && emptyText.type === 'text');
    assert.deepEqual(JSON.parse(emptyText.text).papers, []);
    const failed = await client.callTool({ name: 'search_papers', arguments: { query: 'all:error' } });
    assert.equal(failed.isError, true);
    const errorText = failed.content.find((block) => block.type === 'text');
    assert.ok(errorText && errorText.type === 'text');
    assert.equal(JSON.parse(errorText.text).error.code, 'SERVICE_ERROR');
  } finally {
    await client.close(); await server.close();
  }
});
