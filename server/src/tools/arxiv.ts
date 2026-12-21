import { setTimeout as sleep } from 'node:timers/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';

export const paperSearchInput = z.object({
  query: z.string().trim().min(3).max(200),
  maxResults: z.number().int().min(1).max(5).default(3),
}).strict();

const paperSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  authors: z.array(z.string().min(1)).min(1),
  abstract: z.string().min(1),
  published: z.iso.datetime({ offset: true }),
  url: z.url(),
});

export type Paper = z.infer<typeof paperSchema>;
export type PaperSearchResult = {
  source: 'arxiv';
  query: string;
  totalResults: number;
  papers: Paper[];
  retrievedAt: string;
  contentScope: 'metadata_and_abstracts';
};

export class ArxivError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ArxivError';
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const parser = new XMLParser({
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => name === 'entry' || name === 'author',
});
const rawEntry = z.object({
  id: z.string(), title: z.string(), summary: z.string(),
  published: z.string(), author: z.array(z.object({ name: z.string() })),
});
const rawFeed = z.object({ feed: z.object({
  totalResults: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative()),
  entry: z.array(z.unknown()).optional(),
}) });

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function parseArxivFeed(xml: string, query: string, maxResults: number): PaperSearchResult {
  try {
    if (Buffer.byteLength(xml, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new ArxivError('RESPONSE_TOO_LARGE', 'arXiv returned more data than this tool accepts.');
    }
    // arXiv's Atom format needs no document types or custom entities.
    if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) {
      throw new ArxivError('INVALID_RESPONSE', 'arXiv returned an unsupported or malformed XML response.');
    }
    const parsed: unknown = parser.parse(xml);
    const feed = rawFeed.parse(parsed).feed;
    const entries = feed.entry ?? [];
    for (const entry of entries) {
      if (typeof entry === 'object' && entry !== null && 'id' in entry &&
          typeof entry.id === 'string' && /^https?:\/\/arxiv\.org\/api\/errors(?:#|\/|$)/.test(entry.id)) {
        throw new ArxivError('QUERY_REJECTED', 'arXiv rejected the search expression. Check its syntax.');
      }
    }
    if (feed.totalResults > 0 && entries.length === 0) {
      throw new ArxivError('INVALID_RESPONSE', 'arXiv reported results but supplied no paper records.');
    }
    const papers = feed.totalResults === 0 ? [] : entries.slice(0, maxResults).map((item) => {
      const entry = rawEntry.parse(item);
      const idUrl = new URL(entry.id);
      const id = idUrl.pathname.slice('/abs/'.length);
      if (!['http:', 'https:'].includes(idUrl.protocol) || idUrl.hostname !== 'arxiv.org' ||
          idUrl.port || idUrl.username || idUrl.password || idUrl.search || idUrl.hash ||
          !idUrl.pathname.startsWith('/abs/') ||
          !/^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?$/.test(id)) {
        throw new ArxivError('INVALID_RESPONSE', 'arXiv returned an unexpected paper identifier.');
      }
      return paperSchema.parse({
        id,
        title: normalize(entry.title),
        authors: entry.author.map((author) => normalize(author.name)),
        abstract: normalize(entry.summary),
        published: entry.published,
        url: `https://arxiv.org/abs/${id}`,
      });
    });
    return {
      source: 'arxiv', query, totalResults: feed.totalResults, papers,
      retrievedAt: new Date().toISOString(), contentScope: 'metadata_and_abstracts',
    };
  } catch (error) {
    if (error instanceof ArxivError) throw error;
    throw new ArxivError('INVALID_RESPONSE', 'arXiv returned paper data this tool could not validate.');
  }
}

async function readBoundedBody(response: Response): Promise<string> {
  if (!response.body) throw new ArxivError('INVALID_RESPONSE', 'arXiv returned no response body.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new ArxivError('RESPONSE_TOO_LARGE', 'arXiv returned more data than this tool accepts.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

type SearchOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  minIntervalMs?: number;
};

// One instance is shared by all search calls in this single-user MCP server.
// Injected options permit deterministic tests without contacting arXiv.
export function createArxivSearch(options: SearchOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10000;
  const minIntervalMs = options.minIntervalMs ?? 3000;
  let queue: Promise<void> = Promise.resolve();
  let lastStart = -Infinity;
  let pending = 0;

  return async (arguments_: unknown): Promise<PaperSearchResult> => {
    const input = paperSearchInput.parse(arguments_);
    if (pending >= 5) throw new ArxivError('BUSY', 'Too many searches are queued. Wait before trying again.');
    pending++;
    const task = queue.then(async () => {
      while (performance.now() - lastStart < minIntervalMs) {
        await sleep(Math.ceil(minIntervalMs - (performance.now() - lastStart)));
      }
      lastStart = performance.now();
      const url = new URL('https://export.arxiv.org/api/query');
      url.search = new URLSearchParams({
        search_query: input.query, start: '0', max_results: String(input.maxResults),
        sortBy: 'relevance', sortOrder: 'descending',
      }).toString();
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const response = await fetchImpl(url, {
          signal, redirect: 'error',
          headers: {
            Accept: 'application/atom+xml',
            'User-Agent': 'VisualResearchAssistant/0.1 (single-user research prototype)',
          },
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw response.status === 429
            ? new ArxivError('RATE_LIMITED', 'arXiv asked us to slow down. Wait before trying another search.')
            : new ArxivError('SERVICE_ERROR', `arXiv returned HTTP ${response.status}. No results were retrieved.`);
        }
        return parseArxivFeed(await readBoundedBody(response), input.query, input.maxResults);
      } catch (error) {
        if (error instanceof ArxivError) throw error;
        if (signal.aborted) throw new ArxivError('TIMEOUT', 'arXiv did not finish responding within the time limit.');
        throw new ArxivError('UNAVAILABLE', 'Could not reach arXiv. No search results were retrieved.');
      }
    });
    queue = task.then(() => undefined, () => undefined);
    try { return await task; } finally { pending--; }
  };
}
