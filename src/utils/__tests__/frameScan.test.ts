/**
 * frameScan.test.ts — Phase 1c WP-3 (G-1): frame-aware DOM scanning
 *
 * Covers the frozen WP-3 design (docs/superpowers/specs/2026-07-13-phase1c-wp3-frame-scan-design.md):
 *   FS-1xx  FRAME_SCAN_BUDGETS named constants (incl. TOTAL_SCAN_CEILING = 2000)
 *   FS-2xx  canonicalizeFrameChain — Frame Chain Canonicalization invariant
 *   FS-3xx  DOM_SCANNER_IIFE budget override (document-scoped, no frame logic inside)
 *   FS-4xx  scoreCandidates — frameChain passthrough, ZERO score effect (frozen principle 7)
 *   FS-5xx  generated spec — __scanAllFrames orchestration (DFS, OQ-1 fallback chain,
 *           ceiling, isolation) + __tryAlts alternative frameChain execution
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../data/store', () => ({
  readAll:  vi.fn().mockReturnValue([]),
  writeAll: vi.fn(),
  findById: vi.fn().mockReturnValue(undefined),
  upsert:   vi.fn((_c: string, r: any) => r),
  remove:   vi.fn().mockReturnValue(false),
  USERS: 'users', PROJECTS: 'projects', LOCATORS: 'locators',
  FUNCTIONS: 'functions', AUDIT: 'audit', SETTINGS: 'settings',
  SCRIPTS: 'scripts', COMMON_DATA: 'common_data',
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, mkdirSync: vi.fn(), writeFileSync: vi.fn() };
});

vi.mock('../systemRunnerKey', () => ({ getSystemRunnerKey: () => 'wp3-test-key' }));

import * as fs from 'fs';
import {
  FRAME_SCAN_BUDGETS,
  canonicalizeFrameChain,
  DOM_SCANNER_IIFE,
  scoreCandidates,
} from '../healingEngine';
import type { DomCandidate, HealingProfile } from '../healingEngine';
import { generateCodegenSpec } from '../codegenGenerator';

// ── FS-1xx: budget constants ──────────────────────────────────────────────────

describe('FS-1xx FRAME_SCAN_BUDGETS — frozen configuration constants', () => {
  it('FS-101: main-frame budgets preserve Phase 1b-ii values', () => {
    expect(FRAME_SCAN_BUDGETS.MAIN_REGULAR).toBe(500);
    expect(FRAME_SCAN_BUDGETS.MAIN_SHADOW).toBe(300);
  });

  it('FS-102: child-frame budgets per frozen design', () => {
    expect(FRAME_SCAN_BUDGETS.CHILD_REGULAR).toBe(200);
    expect(FRAME_SCAN_BUDGETS.CHILD_SHADOW).toBe(100);
  });

  it('FS-103: traversal caps per frozen design', () => {
    expect(FRAME_SCAN_BUDGETS.MAX_FRAME_DEPTH).toBe(3);
    expect(FRAME_SCAN_BUDGETS.MAX_FRAMES_SCANNED).toBe(10);
  });

  it('FS-104: TOTAL_SCAN_CEILING = 2000 (approver decision, OQ-2)', () => {
    expect(FRAME_SCAN_BUDGETS.TOTAL_SCAN_CEILING).toBe(2000);
  });
});

// ── FS-2xx: canonicalization invariant ────────────────────────────────────────

describe('FS-2xx canonicalizeFrameChain — Frame Chain Canonicalization invariant', () => {
  it('FS-201: null / undefined → null (main frame)', () => {
    expect(canonicalizeFrameChain(null)).toBeNull();
    expect(canonicalizeFrameChain(undefined)).toBeNull();
  });

  it('FS-202: canonical input passes through unchanged', () => {
    expect(canonicalizeFrameChain('#a >> #b')).toBe('#a >> #b');
    expect(canonicalizeFrameChain('#a')).toBe('#a');
  });

  it('FS-203: whitespace around segments is trimmed', () => {
    expect(canonicalizeFrameChain('#a  >>   #b')).toBe('#a >> #b');
    expect(canonicalizeFrameChain('  #a >> #b  ')).toBe('#a >> #b');
  });

  it('FS-204: repeated separators collapse (empty segments dropped)', () => {
    expect(canonicalizeFrameChain('#a >> >> #b')).toBe('#a >> #b');
    expect(canonicalizeFrameChain('#a >>>> #b')).toBe('#a >> #b');
  });

  it('FS-205: separator-only / empty input → null', () => {
    expect(canonicalizeFrameChain('')).toBeNull();
    expect(canonicalizeFrameChain('   ')).toBeNull();
    expect(canonicalizeFrameChain('>>')).toBeNull();
    expect(canonicalizeFrameChain(' >> >> ')).toBeNull();
  });

  it('FS-206: attribute-selector segments survive canonicalization', () => {
    expect(canonicalizeFrameChain('iframe[name="pay"] >>  iframe[src*="/checkout"]'))
      .toBe('iframe[name="pay"] >> iframe[src*="/checkout"]');
  });
});

// ── FS-3xx: IIFE budget override ──────────────────────────────────────────────

describe('FS-3xx DOM_SCANNER_IIFE — budget override, document-scoped', () => {
  it('FS-301: accepts an optional budget parameter', () => {
    expect(DOM_SCANNER_IIFE).toContain('function __qaDomScan(budget)');
  });

  it('FS-302: defaults preserve Phase 1b-ii budgets (500 regular / 300 shadow)', () => {
    // OLD (pre-WP-7B pin — SHADOW_L1 sub-cap removed when the shadow budget became a
    // single global cap; see shadowTraversal.test.ts ST-2xx):
    //   expect(DOM_SCANNER_IIFE).toContain('SHADOW_TOTAL < 200 ? SHADOW_TOTAL : 200');
    expect(DOM_SCANNER_IIFE).toContain('(budget && budget.regular) || 500');
    expect(DOM_SCANNER_IIFE).toContain('(budget && budget.shadow)  || 300');
  });

  it('FS-303: scan limits use the budget variables, not literals', () => {
    // OLD (pre-WP-7B pin): expect(...).toContain('shadowCandidates.length >= SHADOW_L1');
    // WP-7B: shadow discovery is bounded by the SINGLE global SHADOW_TOTAL cap.
    expect(DOM_SCANNER_IIFE).toContain('.slice(0, REG_LIMIT)');
    expect(DOM_SCANNER_IIFE).toContain('shadowCandidates.length >= SHADOW_TOTAL');
    // (retirement of the live SHADOW_L1 declaration is asserted in shadowTraversal ST-902)
  });

  it('FS-304: NO frame logic inside the IIFE (frozen principle 1 — caller-orchestrated)', () => {
    expect(DOM_SCANNER_IIFE).not.toContain('frameChain');
    expect(DOM_SCANNER_IIFE).not.toContain('frameLocator');
    expect(DOM_SCANNER_IIFE).not.toContain('childFrames');
  });

  it('FS-305: Phase 1b-ii shadow machinery intact (SC-2 companions)', () => {
    expect(DOM_SCANNER_IIFE).toContain('bestHostSel');
    expect(DOM_SCANNER_IIFE).toContain('shadowHostSelector');
    expect(DOM_SCANNER_IIFE).toContain('hasShadow');
  });
});

// ── FS-4xx: scoring neutrality (frozen principle 7) ───────────────────────────

const profile: HealingProfile = {
  tag: 'input', text: null, ariaLabel: 'Email', placeholder: 'Enter email',
  name: 'email', id: null, testId: null, classes: ['form-control'],
  parentTag: 'div', parentId: null, parentClass: null, domDepth: 5, siblingIndex: 0,
} as unknown as HealingProfile;

function candidate(extra: Partial<DomCandidate> = {}): DomCandidate {
  return {
    tag: 'input', id: null, testId: null, ariaLabel: 'Email', role: null,
    text: null, classes: ['form-control'], placeholder: 'Enter email', name: 'email',
    parentTag: 'div', parentId: null, parentClass: null, domDepth: 5, siblingIndex: 0,
    cssSelector: 'div > input:nth-child(1)',
    interactionClasses: ['fillable'],
    ...extra,
  } as DomCandidate;
}

describe('FS-4xx scoreCandidates — frameChain is score-neutral (frozen principle 7)', () => {
  it('FS-401: identical candidate scores IDENTICALLY with frameChain absent, null, and set', () => {
    const absent  = scoreCandidates(profile, [candidate()], 'FILL')[0];
    const mainFrm = scoreCandidates(profile, [candidate({ frameChain: null })], 'FILL')[0];
    const framed  = scoreCandidates(profile, [candidate({ frameChain: '#pay >> #inner' })], 'FILL')[0];
    expect(mainFrm.score).toBe(absent.score);
    expect(framed.score).toBe(absent.score);
    expect(framed.breakdown).toEqual(absent.breakdown);
  });

  it('FS-402: frameChain passes through to the ranked result via candidate', () => {
    const ranked = scoreCandidates(profile, [candidate({ frameChain: '#pay' })], 'FILL');
    expect(ranked[0].candidate.frameChain).toBe('#pay');
  });

  it('FS-403: bestSelector never embeds the frame path (Frame Context Invariant)', () => {
    const ranked = scoreCandidates(profile, [candidate({ frameChain: '#pay >> #inner' })], 'FILL');
    expect(ranked[0].bestSelector).not.toContain('#pay');
    expect(ranked[0].bestSelector).not.toContain('>>');
  });
});

// ── FS-5xx: generated spec orchestration ──────────────────────────────────────

function genSpec(): string {
  (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mockClear();
  generateCodegenSpec({
    suiteName: 'WP3 Frame Scan Suite',
    suiteId: 'suite-wp3',
    runId: 'wp3runid-0000-0000',
    scripts: [{
      id: 'sc-wp3', title: 'WP3 Script', projectId: 'proj-wp3',
      steps: [{
        id: 's1', order: 1, keyword: 'CLICK', locator: '#btn', locatorId: 'lid-1',
        locatorType: 'css', valueMode: 'static', value: null, testData: [],
        description: 'click', screenshot: false,
      }],
    } as any],
    project: { id: 'proj-wp3', name: 'WP3', appUrl: 'https://app.test' } as any,
    environment: null,
    allFunctions: [],
  } as any);
  const calls = (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mock.calls;
  return String(calls.find(c => String(c[0]).endsWith('.spec.ts'))?.[1] ?? '');
}

describe('FS-5xx generated spec — __scanAllFrames + frame-aware T2', () => {
  const spec = genSpec();

  it('FS-501: __scanAllFrames helper is emitted with baked budget constants', () => {
    expect(spec).toContain('async function __scanAllFrames(page: any)');
    expect(spec).toContain(`"TOTAL_SCAN_CEILING":${FRAME_SCAN_BUDGETS.TOTAL_SCAN_CEILING}`);
    expect(spec).toContain(`"CHILD_REGULAR":${FRAME_SCAN_BUDGETS.CHILD_REGULAR}`);
    expect(spec).toContain(`"MAX_FRAME_DEPTH":${FRAME_SCAN_BUDGETS.MAX_FRAME_DEPTH}`);
  });

  it('FS-502: main frame is tagged null and scanned first (Frame Context Invariant)', () => {
    // NOTE: use the precise frame-walker declaration, not a bare '__walk' substring —
    // WP-7B added '__walkShadow' inside the (earlier-emitted) IIFE, which a loose
    // '__walk' match would find first.
    expect(spec).toContain('c.frameChain = null');
    expect(spec.indexOf('c.frameChain = null')).toBeLessThan(spec.indexOf('const __walk = async (frame:'));
  });

  it('FS-503: OQ-1 fallback chain — #id → [name] → [src*=] → nth-of-type → skip', () => {
    const idIdx   = spec.indexOf(`if (f.id) { const s = '#' + f.id`);
    const nameIdx = spec.indexOf(`f.getAttribute('name')`);
    const srcIdx  = spec.indexOf(`f.getAttribute('src')`);
    const nthIdx  = spec.indexOf('iframe:nth-of-type');
    expect(idIdx).toBeGreaterThan(-1);
    expect(nameIdx).toBeGreaterThan(idIdx);
    expect(srcIdx).toBeGreaterThan(nameIdx);
    expect(nthIdx).toBeGreaterThan(srcIdx);
    // ambiguity safeguard: nth-of-type verified unique, else skip
    expect(spec).toContain('return uniq(s) ? s : null;');
  });

  it('FS-504: visibility filter + per-frame failure isolation present', () => {
    expect(spec).toContain('r.width > 0 && r.height > 0');
    expect(spec).toContain('catch { return; } // per-frame failure isolation');
  });

  it('FS-505: child scans pass reduced budgets to __DOM_SCAN', () => {
    expect(spec).toContain('{ regular: __FRAME_BUDGETS.CHILD_REGULAR, shadow: __FRAME_BUDGETS.CHILD_SHADOW }');
  });

  it('FS-506: ceiling enforced — remaining capacity computed and sliced', () => {
    expect(spec).toContain('__FRAME_BUDGETS.TOTAL_SCAN_CEILING - all.length');
    expect(spec).toContain('cands.slice(0, remaining)');
  });

  it('FS-507: canonical chain construction uses the invariant format only', () => {
    expect(spec).toContain(`parentChain + ' >> ' + seg`);
  });

  it('FS-508: __tryAlts executes an alternative in ITS frame when frameChain present, step ctx otherwise', () => {
    expect(spec).toContain(`(alt as any).frameChain !== undefined ? (alt as any).frameChain : iframeCtx`);
    expect(spec).toContain('__buildLoc(page, alt.selector, alt.selectorType, __altFc)');
  });

  it('FS-509: DFS entry — child frames walked from mainFrame()', () => {
    expect(spec).toContain('page.mainFrame().childFrames()');
    expect(spec).toContain('frame.childFrames()');
  });
});

// ── FS-6xx: serialization idempotency (approver guard) ────────────────────────
// "Persist → reload → heal → persist again → JSON identical". frameChain is the
// first persisted frame field; canonicalization at the persistence boundary must
// be a fixed point so a re-heal never rewrites a logically-identical path.

describe('FS-6xx frameChain serialization idempotency (approver guard)', () => {
  it('FS-601: canonicalizeFrameChain is a fixed point — canon(canon(x)) === canon(x)', () => {
    const inputs = ['#a >> #b', '#a  >>   #b', '  #a >> >> #b ', 'iframe[name="p"] >> #x', '#solo', ''];
    for (const raw of inputs) {
      const once  = canonicalizeFrameChain(raw);
      const twice = canonicalizeFrameChain(once);
      expect(twice).toBe(once);
    }
  });

  it('FS-602: a canonicalized alternative survives a JSON persist→reload round-trip unchanged', () => {
    const alt = { selector: '#inner', selectorType: 'css', confidence: 90, frameChain: canonicalizeFrameChain('#pay  >>  #card') };
    const reloaded = JSON.parse(JSON.stringify(alt));
    // Re-canonicalize on the way back out (simulates the persistence boundary on re-heal)
    const reCanon = { ...reloaded, frameChain: canonicalizeFrameChain(reloaded.frameChain) };
    expect(reCanon).toEqual(alt);
  });

  it('FS-603: a non-frame (main) alternative round-trips with frameChain null, not rewritten', () => {
    const alt = { selector: '#top', selectorType: 'css', confidence: 80, frameChain: canonicalizeFrameChain(null) };
    expect(alt.frameChain).toBeNull();
    const reCanon = canonicalizeFrameChain(JSON.parse(JSON.stringify(alt)).frameChain);
    expect(reCanon).toBeNull();
  });

  it('FS-604: pre-WP-3 alternative (no frameChain field) stays field-absent through canonicalization intent', () => {
    // Field ABSENT must be distinguishable from null (main frame). Canonicalizing an
    // absent field yields null, but the persistence code only writes the field when
    // it was PRESENT on the candidate — this test documents that contract at the data level.
    const legacyAlt: any = { selector: '#x', selectorType: 'css', confidence: 70 };
    expect('frameChain' in legacyAlt).toBe(false);
    const reloaded = JSON.parse(JSON.stringify(legacyAlt));
    expect('frameChain' in reloaded).toBe(false);
  });
});
