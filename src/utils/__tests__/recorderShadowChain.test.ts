/**
 * recorderShadowChain.test.ts — Phase 1c WP-6 (G-5)
 *
 * The recorder (recorder-extension/content_script.js) is a browser IIFE with no unit
 * harness. Following the WP-7B pattern, these tests EXTRACT the real recorder functions
 * from the source text and EXECUTE them against a lightweight mock DOM (mock ShadowRoot
 * class + mock elements) — proving the WP-6 recorder invariants behaviorally:
 *
 *   RC-1xx  shadowHostChain — full outermost→innermost chain (I1), stable-only (I2),
 *           discard-on-unstable (I3), canonical separator (I4), depth-1 byte-compat (I6)
 *   RC-2xx  countMatchesShadow — multi-hop chain walk + single-hop backward compatibility
 *
 * Execution + parser passthrough (LM-6xx) + codegen multi-hop (WP-7A) together form the
 * Recorder→Parser→Codegen→Spec validation chain the approver agreed for recorder work.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const SRC = fs.readFileSync(
  path.resolve(__dirname, '../../../recorder-extension/content_script.js'),
  'utf8',
);

// Extract a top-level `function NAME(...) { ... }` by brace matching.
function extractFn(name: string): string {
  const start = SRC.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', start);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) return SRC.slice(start, i + 1); }
  }
  throw new Error('unbalanced braces for ' + name);
}

// Extract the `const DYNAMIC_ID_PATTERNS = [ ... ];` array literal (dependency of isDynamicId).
function extractDynamicIdPatterns(): string {
  const start = SRC.indexOf('const DYNAMIC_ID_PATTERNS = [');
  let i = SRC.indexOf('[', start);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '[') depth++;
    else if (SRC[i] === ']') { depth--; if (depth === 0) return SRC.slice(start, i + 1) + ';'; }
  }
  throw new Error('unbalanced brackets for DYNAMIC_ID_PATTERNS');
}

// Build an executable harness from the REAL recorder source (no drift).
function buildHarness(document: any) {
  class MockShadowRoot { host: any; constructor(host: any) { this.host = host; } }
  const factory = new Function(
    'ShadowRoot', 'document',
    [
      extractDynamicIdPatterns(),
      extractFn('isDynamicId'),
      extractFn('isShadowHosted'),
      extractFn('bestStableHostSelector'),
      extractFn('shadowHostChain'),
      extractFn('countMatchesShadow'),
      'return { isDynamicId, isShadowHosted, bestStableHostSelector, shadowHostChain, countMatchesShadow };',
    ].join('\n'),
  );
  return { api: factory(MockShadowRoot, document), MockShadowRoot };
}

// ── RC-1xx: shadowHostChain capture ───────────────────────────────────────────

describe('RC-1xx shadowHostChain — nested host-chain capture', () => {
  // Mock element with a getAttribute over a small attr map.
  const el = (opts: { id?: string; testid?: string; parentNode?: any }) => ({
    id: opts.id ?? '',
    parentNode: opts.parentNode ?? null,
    getAttribute(a: string) { return a === 'data-testid' ? (opts.testid ?? null) : null; },
  });

  it('RC-101: depth-2 stable chain → "#a >>> #b" (outermost → innermost, I1/I4)', () => {
    const { api, MockShadowRoot } = buildHarness({});
    const hostA = el({ id: 'a' });               // outer host, stable
    const srA = new MockShadowRoot(hostA);
    const hostB = el({ id: 'b', parentNode: srA }); // inner host, lives in A's shadow
    const srB = new MockShadowRoot(hostB);
    const target = el({ id: 't', parentNode: srB }); // target lives in B's shadow
    expect(api.shadowHostChain(target)).toBe('#a >>> #b');
  });

  it('RC-102: depth-1 chain is a single selector, no separator (I6 byte-compat)', () => {
    const { api, MockShadowRoot } = buildHarness({});
    const hostA = el({ testid: 'panel' });
    const target = el({ parentNode: new MockShadowRoot(hostA) });
    expect(api.shadowHostChain(target)).toBe('[data-testid="panel"]');
  });

  it('RC-103: any unstable host discards the WHOLE chain (I3)', () => {
    const { api, MockShadowRoot } = buildHarness({});
    const hostA = el({ id: '12345' });           // dynamic numeric id → unstable, no testid
    const srA = new MockShadowRoot(hostA);
    const hostB = el({ id: 'b', parentNode: srA });
    const target = el({ id: 't', parentNode: new MockShadowRoot(hostB) });
    expect(api.shadowHostChain(target)).toBeNull(); // outer unstable → no chain at all
  });

  it('RC-104: non-shadow element → null', () => {
    const { api } = buildHarness({});
    expect(api.shadowHostChain(el({ id: 'x', parentNode: el({ id: 'body' }) }))).toBeNull();
  });

  it('RC-105: light nesting inside a shadow root is traversed (parentNode walk)', () => {
    const { api, MockShadowRoot } = buildHarness({});
    const hostA = el({ id: 'a' });
    const srA = new MockShadowRoot(hostA);
    const wrapper = el({ id: 'w', parentNode: srA }); // a plain div inside the shadow root
    const target = el({ id: 't', parentNode: wrapper });
    expect(api.shadowHostChain(target)).toBe('#a');
  });

  it('RC-106: depth-3 stable chain composes all hops in order', () => {
    const { api, MockShadowRoot } = buildHarness({});
    const hostA = el({ id: 'a' });
    const hostB = el({ id: 'b', parentNode: new MockShadowRoot(hostA) });
    const hostC = el({ id: 'c', parentNode: new MockShadowRoot(hostB) });
    const target = el({ id: 't', parentNode: new MockShadowRoot(hostC) });
    expect(api.shadowHostChain(target)).toBe('#a >>> #b >>> #c');
  });
});

// ── RC-2xx: countMatchesShadow multi-hop ──────────────────────────────────────

describe('RC-2xx countMatchesShadow — multi-hop verification', () => {
  const root = (map: Record<string, any[]>) => ({
    querySelectorAll: (s: string) => map[s] ?? [],
  });

  it('RC-201: multi-hop chain walks each boundary then counts inner', () => {
    const inner = {};
    const hostB = { shadowRoot: root({ '#inner': [inner] }) };
    const hostA = { shadowRoot: root({ '#b': [hostB] }) };
    const document = root({ '#a': [hostA] });
    const { api } = buildHarness(document);
    expect(api.countMatchesShadow('#a >>> #b', '#inner')).toBe(1);
  });

  it('RC-202: single-hop is byte-compatible with pre-WP-6 behavior', () => {
    const inner = {};
    const hostA = { shadowRoot: root({ '#x': [inner] }) };
    const document = root({ '#a': [hostA] });
    const { api } = buildHarness(document);
    expect(api.countMatchesShadow('#a', '#x')).toBe(1);
  });

  it('RC-203: an unreachable host in the chain yields 0 (candidate would be discarded)', () => {
    const hostA = { shadowRoot: root({ /* no #missing */ }) };
    const document = root({ '#a': [hostA] });
    const { api } = buildHarness(document);
    expect(api.countMatchesShadow('#a >>> #missing', '#inner')).toBe(0);
  });

  it('RC-204: ambiguous inner across two innermost roots sums the matches (non-unique)', () => {
    const i1 = {}; const i2 = {};
    const hostB1 = { shadowRoot: root({ '#inner': [i1] }) };
    const hostB2 = { shadowRoot: root({ '#inner': [i2] }) };
    const hostA = { shadowRoot: root({ '.b': [hostB1, hostB2] }) };
    const document = root({ '#a': [hostA] });
    const { api } = buildHarness(document);
    expect(api.countMatchesShadow('#a >>> .b', '#inner')).toBe(2); // matchCount 2 → not unique
  });
});
