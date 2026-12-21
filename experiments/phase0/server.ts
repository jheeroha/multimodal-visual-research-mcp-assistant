import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { registerPaperSearch } from '../../server/src/mcp/paper-tool.ts';
import { registerResearchNotes } from '../../server/src/mcp/note-tool.ts';

// Load and validate our synthetic test records.
const recordSchema = z.object({
  location: z.string(),
  verificationCode: z.string(),
});

const records = z.record(z.string(), recordSchema).parse(
  JSON.parse(
    readFileSync(new URL('./lookup-data.json', import.meta.url), 'utf8'),
  ),
);

serveStdio(() => {
  const server = new McpServer({
    name: 'research-tools-prototype',
    version: '0.2.0',
  });

  server.registerTool(
    'lookup_sample',
    {
      description:
        'Look up a sample identifier in a synthetic local test dataset. ' +
        'Returns its storage location and verification code when found.',
      inputSchema: z.object({
        identifier: z.string().regex(/^LAB-[A-Z0-9]{3}$/),
      }).strict(),
      annotations: { readOnlyHint: true },
    },
    async ({ identifier }) => {
      // A deliberate failure lets us test error handling later.
      if (identifier === 'LAB-ERR') {
        throw new Error('Synthetic lookup failure for testing');
      }

      const record = records[identifier];
      const result = record
        ? { found: true, identifier, ...record }
        : { found: false, identifier };

      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    },
  );

  registerPaperSearch(server);
  // No trusted host approval channel exists in this original experiment.
  // Discoverable, but writes remain denied until host integration supplies grants.
  registerResearchNotes(server);
  return server;
});

console.error('Research prototype MCP server started (lookup, paper search, approval-gated notes)');
