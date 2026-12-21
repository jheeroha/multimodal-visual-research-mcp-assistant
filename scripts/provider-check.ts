import { modelFailureDetails } from '../server/src/agent/model-error.ts';
import { GoogleGenAI } from '@google/genai';
import { researchModel } from '../server/src/agent/gemini.ts';

// Default: credential-free reachability. --sdk: one real minimal SDK request.
// Neither mode prints environment values, keys, response bodies or headers.
const headersOnly = process.argv.includes('--headers');
if (process.argv.includes('--sdk') || headersOnly) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.log({ result: 'BLOCKED', reason: 'GEMINI_API_KEY absent' });
    process.exit(1);
  }
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    console.log({ event: 'local_header_validation', keyPrintableAscii: false,
      invalidHeaderNames: ['x-goog-api-key'], noRequestSent: true });
    process.exit(1);
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    console.log({ event: 'sdk_transport', expectedHost: target.hostname === 'generativelanguage.googleapis.com',
      https: target.protocol === 'https:', method: init?.method === 'POST' ? 'POST' : 'OTHER' });
    if (target.origin !== 'https://generativelanguage.googleapis.com' || target.username || target.password) {
      throw new Error('Unexpected provider endpoint; no request sent.');
    }
    if (headersOnly) {
      const knownNames = new Set(['content-type', 'user-agent', 'x-goog-api-client', 'x-goog-api-key', 'x-server-timeout']);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const invalidHeaderNames = [...headers].filter(([, value]) => /[^\t\x20-\x7e\x80-\xff]/.test(value))
        .map(([name]) => knownNames.has(name) ? name : 'unrecognized_header');
      console.log({ event: 'local_header_validation',
        keyPrintableAscii: /^[\x21-\x7e]+$/.test(apiKey), invalidHeaderNames });
      // Explicitly labeled interception: no network or actual provider response.
      return new Response(JSON.stringify({ candidates: [] }), { headers: { 'Content-Type': 'application/json' } });
    }
    try { return await originalFetch(input, { ...init, redirect: 'error' }); }
    catch (error) { console.log({ event: 'sdk_transport_error', ...modelFailureDetails(error) }); throw error; }
  };
  try {
    const ai = new GoogleGenAI({ apiKey, httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com/',
      timeout: 10_000, retryOptions: { attempts: 1 },
    } });
    const response = await ai.models.generateContent({ model: researchModel, contents: 'Reply only OK.',
      config: { temperature: 0, maxOutputTokens: 16 },
    });
    if (headersOnly) console.log({ headerCheckCompleted: true, noRequestSent: true, syntheticResponse: true });
    else console.log({ responseReceived: true, hasCandidate: !!response.candidates?.[0],
      reportedTotalTokens: response.usageMetadata?.totalTokenCount ?? 'unknown' });
  } catch (error) {
    console.log({ responseReceived: false, ...modelFailureDetails(error) }); process.exitCode = 1;
  } finally { globalThis.fetch = originalFetch; }
} else try {
  const response = await fetch('https://generativelanguage.googleapis.com/', {
    signal: AbortSignal.timeout(10_000),
  });
  console.log({ reachable: true, status: response.status });
} catch (error) {
  console.log({ reachable: false, ...modelFailureDetails(error) });
  process.exitCode = 1;
}
