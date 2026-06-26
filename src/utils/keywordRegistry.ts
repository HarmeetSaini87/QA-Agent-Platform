/**
 * keywordRegistry.ts — cached read-only view of src/data/keywords.json.
 * keywords.json is the source of truth (CLAUDE.md rule #4). Used to validate
 * a keyword and to know whether it requires a value.
 */
import * as fs from 'fs';
import * as path from 'path';

interface KwJson { categories?: Array<{ keywords?: Array<{ key: string; needsValue?: boolean }> }>; }

let _cache: { keys: Set<string>; needsValue: Record<string, boolean> } | null = null;

function load() {
  if (_cache) return _cache;
  const keys = new Set<string>();
  const needsValue: Record<string, boolean> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.resolve('src/data/keywords.json'), 'utf-8')) as KwJson;
    for (const cat of raw.categories ?? []) {
      for (const kw of cat.keywords ?? []) {
        const k = (kw.key || '').toUpperCase().trim();
        if (!k) continue;
        keys.add(k);
        needsValue[k] = !!kw.needsValue;
      }
    }
  } catch { /* empty registry on read failure — isValidKeyword will return false */ }
  _cache = { keys, needsValue };
  return _cache;
}

function norm(k: string): string { return (k || '').toUpperCase().trim(); }

export function isValidKeyword(key: string): boolean { return load().keys.has(norm(key)); }
export function keywordNeedsValue(key: string): boolean { return !!load().needsValue[norm(key)]; }
