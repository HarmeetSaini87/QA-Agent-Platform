/**
 * store.ts
 * JSON-based file storage layer.
 * Each collection lives in  data/<collection>.json
 * Thread-safety: synchronous reads/writes (single-process, no concurrency issues).
 */

import * as fs   from 'fs';
import * as path from 'path';

// DATA_DIR is configurable via .env so dev and prod instances use separate storage.
// Default: ./data (preserves existing production behaviour when no .env var is set).
// MUST be resolved dynamically — a module-level const freezes on first import and
// ignores later env changes (e.g. tests that set DATA_DIR before each test case).
function getDataDir(): string {
  const dir = path.resolve(process.env.DATA_DIR || 'data');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ── Generic helpers ────────────────────────────────────────────────────────────

function filePath(collection: string): string {
  return path.join(getDataDir(), `${collection}.json`);
}

export function readAll<T>(collection: string): T[] {
  const f = filePath(collection);
  if (!fs.existsSync(f)) return [];
  // OLD: try { return JSON.parse(fs.readFileSync(f, 'utf-8')) as T[]; } catch { return []; }
  // Two failures, both silent, that together destroy data:
  //   1. A UTF-8 BOM makes JSON.parse throw. Windows editors and PowerShell's
  //      `Out-File -Encoding utf8` (5.1) both write one. Strip it before parsing.
  //   2. Returning [] for an UNPARSEABLE file is indistinguishable from "empty
  //      collection", so callers that merge-then-write persist defaults OVER the real
  //      data. That is how data/settings.json lost nlApiKey, t4LlmConfig, nlProvider
  //      and resolverMode: one BOM'd write, then a restart, then a save.
  // A missing file still legitimately yields []. A corrupt one now throws loudly so a
  // caller cannot quietly overwrite it.
  let raw: string;
  try { raw = fs.readFileSync(f, 'utf-8'); }
  catch { return []; }
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);   // strip BOM
  if (!raw.trim()) return [];                              // genuinely empty file
  try { return JSON.parse(raw) as T[]; }
  catch (err) {
    throw new Error(
      `[store] ${collection} is present but unparseable — refusing to report it as empty, ` +
      `because the caller would overwrite it with defaults. Fix or restore the file. ` +
      `(${(err as Error).message})`
    );
  }
}

export function writeAll<T>(collection: string, records: T[]): void {
  fs.writeFileSync(filePath(collection), JSON.stringify(records, null, 2));
}

export function findById<T extends { id: string }>(collection: string, id: string): T | undefined {
  return readAll<T>(collection).find(r => r.id === id);
}

export function upsert<T extends { id: string }>(collection: string, record: T): T {
  const all  = readAll<T>(collection);
  const idx  = all.findIndex(r => r.id === record.id);
  if (idx >= 0) all[idx] = record; else all.push(record);
  writeAll(collection, all);
  return record;
}

export function remove(collection: string, id: string): boolean {
  const all     = readAll<{ id: string }>(collection);
  const filtered = all.filter(r => r.id !== id);
  if (filtered.length === all.length) return false;
  writeAll(collection, filtered);
  return true;
}

// ── Collection names ───────────────────────────────────────────────────────────

export const USERS       = 'users';
export const PROJECTS    = 'projects';
export const LOCATORS    = 'locators';
export const FUNCTIONS   = 'functions';
export const AUDIT       = 'audit';
export const SETTINGS    = 'settings';
export const SCRIPTS     = 'scripts';
export const SUITES      = 'suites';
export const COMMON_DATA = 'common_data';
export const SCHEDULES   = 'schedules';
export const APIKEYS     = 'apikeys';
export const COMPONENTS  = 'components';

export const API_ENVS        = 'api-envs';
export const API_COLLECTIONS = 'api-collections';
export const API_SUITES      = 'api-suites';

export const DB_CONNECTIONS = 'db-connections';
