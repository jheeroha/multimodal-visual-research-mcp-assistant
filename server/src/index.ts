import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { createWebApp } from './http/app.ts';
import { createGeminiGenerate } from './agent/gemini.ts';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
const databasePath = resolve(process.env.RESEARCH_NOTES_DB ?? join(process.env.LOCALAPPDATA ?? tmpdir(), 'VisualResearchAssistant', 'notes.sqlite'));
mkdirSync(dirname(databasePath), { recursive: true });
const keyFile = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'VisualResearchAssistant', 'gemini.env')
  : undefined;
const geminiKey = process.env.GEMINI_API_KEY || (keyFile && existsSync(keyFile)
  ? parseEnv(readFileSync(keyFile, 'utf8').replace(/^\uFEFF/, '')).GEMINI_API_KEY
  : undefined);
const generate = geminiKey ? createGeminiGenerate(geminiKey) : undefined;
const app = createWebApp({ databasePath, generate });
const origin = await app.listen(port);
console.log(`Visual Research Assistant: ${origin}`);
console.log(generate ? 'Gemini configured. Notes require exact-content confirmation.' : 'Gemini key absent. Set GEMINI_API_KEY or configure the local gemini.env file and restart for live answers.');
console.log(`Local notes database: ${databasePath}`);
let stopping = false;
async function stop() { if (stopping) return; stopping = true; await app.close(); }
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
