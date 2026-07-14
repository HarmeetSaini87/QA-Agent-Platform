/**
 * shadowTraversal.test.ts — Phase 1c WP-7B (G-4, Stage B: N-level shadow discovery)
 *
 * WP-7B replaces the IIFE's two hand-unrolled shadow blocks (L1 + L2) with one
 * recursive pre-order DFS. Because the project has no DOM test harness (node env,
 * no jsdom), these tests EXECUTE THE REAL traversal source extracted from
 * DOM_SCANNER_IIFE against a lightweight mock host-tree — proving the six frozen
 * WP-7B rules behaviorally, not just by string match:
 *
 *   R1 deterministic order   ST-1xx
 *   R2 global budget (per scan, no per-host caps)  ST-2xx
 *   R3 mandatory host check → skip subtree          ST-3xx
 *   R4 visited set (no revisit)                     ST-4xx
 *   R5 pre-order (host before descendants)          ST-5xx
 *   R6 hard stop at budget exhaustion               ST-2xx
 *   N-level generalization                          ST-6xx
 *
 * ST-9xx also pins the IIFE-string structure (the old L1/L2 markers are gone).
 */
import { describe, it, expect } from 'vitest';
import { DOM_SCANNER_IIFE } from '../healingEngine';

// ── Harness: extract the real __walkShadow region and run it on a mock tree ────

const REGION = (() => {
  const start = DOM_SCANNER_IIFE.indexOf('var __shadowVisited');
  const marker = '__walkShadow(document, null, 1);';
  const end = DOM_SCANNER_IIFE.indexOf(marker) + marker.length;
  return DOM_SCANNER_IIFE.slice(start, end);
})();

type El = { id?: string; _stable?: boolean; _tid?: string; shadowRoot: Root | null; getAttribute: (a: string) => string | null };
type Root = { querySelectorAll: (sel: string) => any[] };

function mkRoot(descendants: El[], interactive: any[]): Root {
  // querySelectorAll('*') → light descendants of this root (does NOT cross shadow boundaries,
  // mirroring real DOM); any other selector → the interactive elements.
  return { querySelectorAll: (sel: string) => (sel === '*' ? descendants : interactive) };
}
function mkHost(id: string, opts: { stable?: boolean; shadow: Root }): El {
  return {
    id,
    _stable: opts.stable !== false,
    shadowRoot: opts.shadow,
    getAttribute: () => null,
  };
}
// bestHostSel mirror for the harness: stable → '#id', unstable → null (skip subtree).
const bestHostSel = (h: El) => (h._stable ? '#' + h.id : null);

function runTraversal(doc: Root, budget: number, budgetObj?: any): string[] {
  const out: any[] = [];
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('document', 'SHADOW_TOTAL', 'bestHostSel', 'INTERACTIVE', 'shadowCandidates', 'budget', REGION)(
    doc, budget, bestHostSel, 'ISEL', out, budgetObj,
  );
  return out.map((c) => c.shadowHostSelector);
}

// ── ST-1xx: determinism ───────────────────────────────────────────────────────

describe('ST-1xx deterministic candidate ordering (R1)', () => {
  it('ST-101: identical trees produce identical candidate order across runs', () => {
    const build = () => {
      const hb = mkHost('b', { shadow: mkRoot([], [{ t: 'b1' }]) });
      const ha = mkHost('a', { shadow: mkRoot([hb], [{ t: 'a1' }]) });
      return mkRoot([ha], []);
    };
    expect(runTraversal(build(), 300)).toEqual(runTraversal(build(), 300));
  });
});

// ── ST-2xx: global budget + hard stop ─────────────────────────────────────────

describe('ST-2xx global budget per scan, hard stop (R2, R6)', () => {
  it('ST-201: stops at exactly SHADOW_TOTAL across the whole scan', () => {
    const ha = mkHost('a', { shadow: mkRoot([], [{ t: '1' }, { t: '2' }, { t: '3' }, { t: '4' }]) });
    expect(runTraversal(mkRoot([ha], []), 2)).toHaveLength(2);
  });

  it('ST-202: budget is GLOBAL — one host does not get a private per-host allowance', () => {
    // Two sibling hosts, 2 candidates each, budget 3 → 2 from first + 1 from second.
    const h1 = mkHost('h1', { shadow: mkRoot([], [{ t: 'x1' }, { t: 'x2' }]) });
    const h2 = mkHost('h2', { shadow: mkRoot([], [{ t: 'y1' }, { t: 'y2' }]) });
    const chains = runTraversal(mkRoot([h1, h2], []), 3);
    expect(chains).toEqual(['#h1', '#h1', '#h2']); // 2 from h1, 1 from h2, then exhausted
  });

  it('ST-203: no partial descent after exhaustion — deeper hosts are not visited', () => {
    const deep = mkHost('deep', { shadow: mkRoot([], [{ t: 'd' }]) });
    const ha = mkHost('a', { shadow: mkRoot([deep], [{ t: '1' }, { t: '2' }]) });
    const chains = runTraversal(mkRoot([ha], []), 2);
    expect(chains).toEqual(['#a', '#a']); // budget hit before descending into #deep
    expect(chains).not.toContain('#a >>> #deep');
  });
});

// ── ST-3xx: host verification → skip subtree ──────────────────────────────────

describe('ST-3xx unstable host skips itself AND its subtree (R3)', () => {
  it('ST-301: a stable host nested under an unstable host is unreachable', () => {
    const stableChild = mkHost('child', { shadow: mkRoot([], [{ t: 'c' }]) });
    const unstable = mkHost('u', { stable: false, shadow: mkRoot([stableChild], [{ t: 'u1' }]) });
    const chains = runTraversal(mkRoot([unstable], []), 300);
    expect(chains).toEqual([]); // unstable host → no candidates, no descent
  });

  it('ST-302: a stable sibling is still collected when another host is unstable', () => {
    const good = mkHost('good', { shadow: mkRoot([], [{ t: 'g' }]) });
    const bad = mkHost('bad', { stable: false, shadow: mkRoot([], [{ t: 'b' }]) });
    expect(runTraversal(mkRoot([bad, good], []), 300)).toEqual(['#good']);
  });
});

// ── ST-4xx: visited set ───────────────────────────────────────────────────────

describe('ST-4xx visited set prevents revisiting a host (R4)', () => {
  it('ST-401: the same host object appearing twice is processed once', () => {
    const ha = mkHost('a', { shadow: mkRoot([], [{ t: '1' }]) });
    const chains = runTraversal(mkRoot([ha, ha], []), 300); // ha listed twice
    expect(chains).toEqual(['#a']);
  });
});

// ── ST-5xx: pre-order ─────────────────────────────────────────────────────────

describe('ST-5xx pre-order DFS — host candidates before descendants (R5)', () => {
  it('ST-501: parent host inner candidate precedes the nested host candidate', () => {
    const hb = mkHost('b', { shadow: mkRoot([], [{ t: 'b1' }]) });
    const ha = mkHost('a', { shadow: mkRoot([hb], [{ t: 'a1' }]) });
    expect(runTraversal(mkRoot([ha], []), 300)).toEqual(['#a', '#a >>> #b']);
  });
});

// ── ST-6xx: N-level generalization ────────────────────────────────────────────

describe('ST-6xx arbitrary-depth chains', () => {
  it('ST-601: depth-4 shadow chain composes all hops', () => {
    const hd = mkHost('d', { shadow: mkRoot([], [{ t: 'd1' }]) });
    const hc = mkHost('c', { shadow: mkRoot([hd], [{ t: 'c1' }]) });
    const hb = mkHost('b', { shadow: mkRoot([hc], [{ t: 'b1' }]) });
    const ha = mkHost('a', { shadow: mkRoot([hb], [{ t: 'a1' }]) });
    expect(runTraversal(mkRoot([ha], []), 300))
      .toEqual(['#a', '#a >>> #b', '#a >>> #b >>> #c', '#a >>> #b >>> #c >>> #d']);
  });

  it('ST-602: depth cap stops runaway nesting (MAX_SHADOW_DEPTH default 10)', () => {
    // Build a 12-deep stable chain; only the first 10 levels should be discovered.
    let shadow = mkRoot([], [{ t: 'leaf' }]);
    let host: El | null = null;
    for (let d = 12; d >= 1; d--) {
      host = mkHost('h' + d, { shadow });
      shadow = mkRoot([host], [{ t: 'i' + d }]);
    }
    const chains = runTraversal(shadow, 300);
    // Deepest emitted chain has at most MAX_SHADOW_DEPTH (10) hops.
    const maxHops = Math.max(...chains.map((c) => c.split(' >>> ').length));
    expect(maxHops).toBeLessThanOrEqual(10);
    expect(chains.length).toBeGreaterThan(0);
  });
});

// ── ST-9xx: IIFE structure (old L1/L2 markers retired) ────────────────────────

describe('ST-9xx IIFE structure reflects the generalized traversal', () => {
  it('ST-901: recursion + the six rules are present', () => {
    expect(DOM_SCANNER_IIFE).toContain('var __walkShadow = function(root, chainSel, depth)');
    expect(DOM_SCANNER_IIFE).toContain('__shadowVisited');          // R4
    expect(DOM_SCANNER_IIFE).toContain('MAX_SHADOW_DEPTH');
    expect(DOM_SCANNER_IIFE).toContain('shadowCandidates.length >= SHADOW_TOTAL'); // R2/R6
  });

  it('ST-902: the old hand-unrolled L1/L2 live code is gone', () => {
    // Tokens unique to the retired L1/L2 blocks' LIVE code (not referenced in the
    // WP-7B comment-out lines, so their absence proves the old algorithm is removed).
    expect(DOM_SCANNER_IIFE).not.toContain('outer2:');       // labeled L2 loop
    expect(DOM_SCANNER_IIFE).not.toContain('l2Hosts');       // L2 host slice
    expect(DOM_SCANNER_IIFE).not.toContain('combinedSel');   // L2 chain builder
    expect(DOM_SCANNER_IIFE).not.toContain('break outer;');  // live labeled break (statement)
    // SHADOW_L1 survives ONLY in the comment-out line, never as a live declaration:
    expect(DOM_SCANNER_IIFE).not.toContain('var SHADOW_L1    =');
  });
});
