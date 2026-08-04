/**
 * storeReadAll.test.ts
 *
 * Regression guard for the settings data loss of 2026-08-01/02.
 *
 * readAll() returned [] for ANY unreadable file. A single BOM-prefixed write made
 * JSON.parse throw, readAll reported "empty", and the settings route then merged over
 * `{ ...DEFAULT_SETTINGS }` and persisted it — permanently losing nlApiKey, t4LlmConfig,
 * nlProvider and resolverMode. A corrupt file must never masquerade as an empty one.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs   from 'fs';
import * as path from 'path';
import { readAll } from '../store';

const DATA_DIR = path.resolve('data');
const NAME     = '__store_readall_test__';
const FILE     = path.join(DATA_DIR, `${NAME}.json`);

const write = (contents: string, bom = false) =>
  fs.writeFileSync(FILE, (bom ? '﻿' : '') + contents, 'utf-8');

beforeEach(() => { try { fs.unlinkSync(FILE); } catch { /* absent */ } });
afterEach(()  => { try { fs.unlinkSync(FILE); } catch { /* absent */ } });

describe('readAll — corrupt file must not masquerade as empty', () => {
  it('parses a normal file', () => {
    write(JSON.stringify([{ id: 'a', keep: 'me' }]));
    expect(readAll<{ id: string; keep: string }>(NAME)).toEqual([{ id: 'a', keep: 'me' }]);
  });

  it('parses a BOM-prefixed file instead of throwing (the actual trigger)', () => {
    write(JSON.stringify([{ id: 'global', nlApiKey: 'secret' }]), true);
    const rows = readAll<{ id: string; nlApiKey: string }>(NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0].nlApiKey).toBe('secret');
  });

  it('THROWS on unparseable content rather than returning []', () => {
    write('{ this is not json');
    expect(() => readAll(NAME)).toThrow(/unparseable/i);
  });

  it('still returns [] for a missing file', () => {
    expect(readAll(NAME)).toEqual([]);
  });

  it('still returns [] for a whitespace-only file', () => {
    write('   \n  ');
    expect(readAll(NAME)).toEqual([]);
  });
});
