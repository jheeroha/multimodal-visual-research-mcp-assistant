import type { McpServer } from '@modelcontextprotocol/server';
import { NoteApprovals, NoteError, noteInput, saveResearchNote } from '../tools/notes.ts';

export function registerResearchNotes(
  server: McpServer,
  options: { databasePath: string; approvals: NoteApprovals } = {
    databasePath: '', approvals: new NoteApprovals(),
  },
): void {
  server.registerTool('save_research_note', {
    description: 'Persist a research note to local SQLite after explicit user approval. ' +
      'Approval must be supplied separately by the trusted host for the exact note. ' +
      'Reuse the same requestId and unchanged content on retries. ' +
      'Source links are references only; this tool does not fetch or verify them.',
    inputSchema: noteInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input) => {
    try {
      const output = saveResearchNote(options.databasePath, input, options.approvals);
      return { content: [{ type: 'text', text: JSON.stringify(output) }] };
    } catch (error) {
      const known = error instanceof NoteError;
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: {
          code: known ? error.code : 'STORAGE_FAILED',
          message: known ? error.message : 'The research note could not be saved.',
        } }) }],
      };
    }
  });
}
