import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGeminiGenerate, researchModel, validateGeminiKey } from '../src/agent/gemini.ts';

test('installed Gemini SDK sends AUTO declarations and preserves correlated content/usage; no provider retries', async () => {
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.GOOGLE_GEMINI_BASE_URL;
  process.env.GOOGLE_GEMINI_BASE_URL = 'https://synthetic-unexpected.invalid';
  let requests = 0;
  // Intercept the SDK HTTP boundary. No provider call, real key or external data.
  globalThis.fetch = async (input, init) => {
    requests++;
    const request = new Request(input, init);
    assert.equal(new URL(request.url).hostname, 'generativelanguage.googleapis.com');
    assert.ok(request.url.includes(researchModel));
    const body = await request.json() as Record<string, any>;
    assert.equal(body.toolConfig.functionCallingConfig.mode, 'AUTO');
    assert.equal(body.tools[0].functionDeclarations[0].name, 'search_papers');
    assert.ok(JSON.stringify(body.systemInstruction).includes('Synthetic system policy'));
    if (requests === 2) return new Response(JSON.stringify({ error: { code: 503, message: 'Synthetic service failure' } }),
      { status: 503, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{
      functionCall: { id: 'sdk-call-42', name: 'search_papers', args: { query: 'all:synthetic' } },
      thoughtSignature: 'synthetic-provider-metadata',
    }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }),
    { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const generate = createGeminiGenerate('synthetic-not-a-real-key');
    const input = { contents: [{ role: 'user', parts: [{ text: 'Synthetic request' }] }],
      declarations: [{ name: 'search_papers', parametersJsonSchema: { type: 'object', properties: {} } }],
      systemInstruction: 'Synthetic system policy', signal: new AbortController().signal,
    };
    const result = await generate(input);
    assert.equal(result.content.parts?.[0]?.functionCall?.id, 'sdk-call-42');
    assert.equal(result.content.parts?.[0]?.thoughtSignature, 'synthetic-provider-metadata');
    assert.equal(result.usage?.totalTokenCount, 15);
    await assert.rejects(generate(input));
    assert.equal(requests, 2, 'SDK retried an operational failure');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.GOOGLE_GEMINI_BASE_URL;
    else process.env.GOOGLE_GEMINI_BASE_URL = originalBaseUrl;
  }
});

test('rejects hidden credential characters before SDK requests without echoing credentials', () => {
  for (const value of ['synthetic-\x7f-secret', 'synthetic-\x00-secret', 'synthetic-\x1b-secret', 'synthetic-\u0100-secret', 'synthetic secret']) {
    assert.throws(() => createGeminiGenerate(value), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /printable ASCII/);
      assert.ok(!error.message.includes(value));
      return true;
    });
  }
  assert.equal(validateGeminiKey('synthetic-valid-header'), 'synthetic-valid-header');
});
