/**
 * multiHopShadowExec.test.ts — Phase 1c WP-7A (G-4, Stage A: execution only)
 *
 * WP-7A is pure multi-hop EXECUTION support — NO traversal/discovery changes.
 * It makes N-level shadow chains ('hostA >>> hostB >>> inner') fully executable by
 * splitting on ALL ' >>> ' separators at every consumption site:
 *   1. buildLocatorExpr        (static primary path — covered by LM-505..510)
 *   2. __buildLoc              (T2/T3 heal runtime helper, generated spec)
 *   3. heal-gate __buildLoc     (debugger/Apply-&-Retry runtime helper, generated spec)
 *
 * This also FIXES a latent defect: Phase 1b-ii already emits L2 shadow candidates
 * whose host is itself a chain ('l1 >>> l2'), so pickBestSelector produced a
 * 3-part selector the old first-split runtime could not execute.
 *
 *   MH-1xx  generated-spec runtime helpers split-all
 *   MH-2xx  end-to-end: L2 shadow candidate → scoreCandidates → executable N-hop locator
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
vi.mock('../systemRunnerKey', () => ({ getSystemRunnerKey: () => 'wp7a-key' }));

import * as fs from 'fs';
import { generateCodegenSpec, generateDebugSpec, buildLocatorExpr } from '../codegenGenerator';
import { scoreCandidates } from '../healingEngine';
import type { DomCandidate, HealingProfile } from '../healingEngine';

const oneStep = () => [{
  id: 's1', order: 1, keyword: 'CLICK', locator: '#btn', locatorId: 'lid-1',
  locatorType: 'css', valueMode: 'static', value: null, testData: [], description: 'c', screenshot: false,
}];

function captureSpec(gen: () => void): string {
  (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mockClear();
  gen();
  const calls = (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mock.calls;
  return String(calls.find(c => String(c[0]).endsWith('.spec.ts'))?.[1] ?? '');
}

function genSpec(): string {
  // T2/T3 __buildLoc (site 2) lives in the codegen spec
  return captureSpec(() => generateCodegenSpec({
    suiteName: 'WP7A', suiteId: 's', runId: 'wp7a-0000-0000',
    scripts: [{ id: 'sc', title: 'P', projectId: 'p', steps: oneStep() } as any],
    project: { id: 'p', name: 'P', appUrl: 'https://app.test' } as any,
    environment: null, allFunctions: [],
  } as any));
}

function genDebugSpec(): string {
  // heal-gate __buildLoc (site 3) lives in the debug spec
  return captureSpec(() => generateDebugSpec({
    sessionId: 'wp7a-dbg-session',
    script: { id: 'sc', title: 'P', projectId: 'p', steps: oneStep() } as any,
    project: { id: 'p', name: 'P', appUrl: 'https://app.test' } as any,
    environment: null, allFunctions: [], port: 3003,
  } as any));
}

// ── MH-1xx: runtime helpers in the generated spec ─────────────────────────────

describe('MH-1xx generated-spec runtime helpers split on ALL " >>> "', () => {
  const spec = genSpec();

  it('MH-101: __buildLoc (T2/T3) uses split-all + reduce, not first-split rejoin', () => {
    expect(spec).toContain(`const __shadowParts = selector.split(' >>> ').map((s: string) => s.trim()).filter(Boolean);`);
    expect(spec).toContain(`return __shadowParts.reduce((acc: any, seg: string) => acc.locator(seg), root);`);
    // old two-part rejoin retired
    expect(spec).not.toContain(`const __shadowInner = __shadowParts.slice(1).join(' >>> ').trim();`);
  });

  it('MH-102: heal-gate __buildLoc (debug spec) uses split-all + reduce', () => {
    const dbg = genDebugSpec();
    expect(dbg).toContain(`const __sp = loc.split(' >>> ').map((s: string) => s.trim()).filter(Boolean);`);
    expect(dbg).toContain(`return __sp.reduce((acc: any, seg: string) => acc.locator(seg), root);`);
    expect(dbg).not.toContain(`const __si = __sp.slice(1).join(' >>> ').trim();`);
  });
});

// ── MH-2xx: L2 shadow candidate now executes end-to-end ───────────────────────

const profile: HealingProfile = {
  tag: 'button', text: null, ariaLabel: null, placeholder: null,
  name: null, id: 'submit', testId: null, classes: ['btn'],
  parentTag: 'div', parentId: null, parentClass: null, domDepth: 4, siblingIndex: 0,
} as unknown as HealingProfile;

// As the IIFE emits for a level-2 shadow element: shadowHostSelector is itself a
// chain 'l1 >>> l2' (combinedSel), and pickBestSelector prepends it to the inner.
function l2ShadowCandidate(): DomCandidate {
  return {
    tag: 'button', id: 'submit', testId: null, ariaLabel: null, role: null,
    text: null, classes: ['btn'], placeholder: null, name: null,
    parentTag: 'div', parentId: null, parentClass: null, domDepth: 4, siblingIndex: 0,
    cssSelector: 'div > button', xpathSelector: null,
    shadowHostSelector: 'outer-widget >>> inner-widget',
    interactionClasses: ['clickable'],
  } as DomCandidate;
}

describe('MH-2xx L2 shadow candidate → executable N-hop locator (latent-defect fix)', () => {
  it('MH-201: pickBestSelector emits a 3-part shadow-css selector for an L2 candidate', () => {
    const best = scoreCandidates(profile, [l2ShadowCandidate()], 'CLICK')[0];
    expect(best.bestType).toBe('shadow-css');
    expect(best.bestSelector).toBe('outer-widget >>> inner-widget >>> #submit');
  });

  it('MH-202: that selector now executes as a full chained locator (was broken pre-WP-7A)', () => {
    const best = scoreCandidates(profile, [l2ShadowCandidate()], 'CLICK')[0];
    expect(buildLocatorExpr(best.bestType, best.bestSelector))
      .toBe(`page.locator("outer-widget").locator("inner-widget").locator("#submit")`);
  });

  it('MH-203: L2 shadow inside an iframe composes frame + all shadow hops', () => {
    const c = { ...l2ShadowCandidate(), frameChain: '#pay' } as DomCandidate;
    const best = scoreCandidates(profile, [c], 'CLICK')[0];
    const fc = best.candidate.frameChain ?? null;
    expect(buildLocatorExpr(best.bestType, best.bestSelector, fc))
      .toBe(`page.frameLocator("#pay").locator("outer-widget").locator("inner-widget").locator("#submit")`);
  });
});
