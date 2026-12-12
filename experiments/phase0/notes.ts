import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

const sourceUrl = z.string().trim().max(2048).url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, 'Source links must use HTTPS without credentials.');

export const noteInput = z.object({
  requestId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(10_000),
  sourceUrls: z.array(sourceUrl).max(5).default([]),
}).strict();

type NoteInput = z.output<typeof noteInput>;
type NoteErrorCode = 'INVALID_INPUT' | 'NOT_AUTHORIZED' | 'REQUEST_ID_CONFLICT' | 'STORAGE_FAILED';

export class NoteError extends Error {
  readonly code: NoteErrorCode;
  constructor(code: NoteErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function validated(input: unknown): NoteInput {
  const parsed = noteInput.safeParse(input);
  if (!parsed.success) throw new NoteError('INVALID_INPUT', 'The research note input is invalid.');
  return parsed.data;
}

function fingerprint(input: NoteInput): string {
  return JSON.stringify(input);
}

// Only trusted host code may call approve/revoke. Neither is an MCP tool.
// This registry is session-local and is deliberately empty by default.
export class NoteApprovals {
  #approved = new Map<string, string>();

  approve(input: unknown): void {
    const note = validated(input);
    this.#approved.set(note.requestId, fingerprint(note));
  }

  revoke(requestId: string): void {
    this.#approved.delete(requestId);
  }

  allows(input: NoteInput): boolean {
    return this.#approved.get(input.requestId) === fingerprint(input);
  }
}

// Every save opens and closes storage. No connection survives a completed call.
// The path and approval registry come from the host, never tool arguments.
export function saveResearchNote(
  databasePath: string,
  input: unknown,
  approvals = new NoteApprovals(),
) {
  const note = validated(input);
  if (!approvals.allows(note)) {
    throw new NoteError('NOT_AUTHORIZED', 'Explicit user approval for this exact note is required.');
  }

  let db: DatabaseSync | undefined;
  try {
    // In-memory databases cannot meet this tool's persistence contract.
    if (!databasePath || databasePath === ':memory:') throw new Error('File-backed storage required');
    db = new DatabaseSync(databasePath, { timeout: 1000 });
    db.exec(`CREATE TABLE IF NOT EXISTS research_notes (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      source_urls TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT`);
    // Serialize insert/read decisions, including callers using other connections.
    db.exec('BEGIN IMMEDIATE');
    try {
      const inserted = db.prepare(`INSERT INTO research_notes
        (id, request_id, title, body, source_urls, created_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING`).run(
        randomUUID(), note.requestId, note.title, note.body,
        JSON.stringify(note.sourceUrls), new Date().toISOString(),
      );
      const row = db.prepare(`SELECT id, request_id, title, body, source_urls, created_at
        FROM research_notes WHERE request_id = ?`).get(note.requestId)!;
      if (row.title !== note.title || row.body !== note.body ||
          row.source_urls !== JSON.stringify(note.sourceUrls)) {
        throw new NoteError('REQUEST_ID_CONFLICT', 'This request ID already belongs to different note content.');
      }
      const result = {
        saved: true,
        created: inserted.changes === 1,
        note: {
          id: String(row.id), requestId: String(row.request_id),
          title: String(row.title), body: String(row.body),
          sourceUrls: JSON.parse(String(row.source_urls)) as string[],
          createdAt: String(row.created_at),
        },
      };
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    if (error instanceof NoteError) throw error;
    // Do not expose filesystem paths, SQL details or note text in errors.
    throw new NoteError('STORAGE_FAILED', 'The research note could not be saved. Storage may be unavailable; retry with the same request ID.');
  } finally {
    db?.close();
  }
}
