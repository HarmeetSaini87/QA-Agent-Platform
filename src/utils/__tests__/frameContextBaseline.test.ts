/**
 * frameContextBaseline.test.ts — Phase 1c WP-1 (G-6)
 *
 * BASELINE regression suite for EXISTING frame machinery. Written per
 * docs/superpowers/specs/2026-07-12-phase1c-implementation-spec.md (WP-1).
 *
 * These tests PIN CURRENT BEHAVIOR before any Phase 1c production change.
 * They make no production code changes and assert what the code does TODAY
 * (verified against source at time of writing):
 *
 *   FC-1xx  NF1 — fixFrameSwitchOrder      (recorderParser.ts:964, via normalizeRecordedSteps)
 *   FC-2xx  NF2 — deduplicateFrameSwitches (recorderParser.ts:982)
 *   FC-3xx  NF4 — dropRedundantFrameSwitches (recorderParser.ts:996)
 *   FC-4xx  frameContext / iframeSelector propagation (parseRecorderEvent, recorderParser.ts:500-501)
 *   FC-5xx  SWITCH FRAME / SWITCH MAIN spec generation + frame stack (codegenGenerator.ts:3056-3084)
 *   FC-6xx  T2 heal helpers — __buildLoc / __tryAlts iframeCtx emission (codegenGenerator.ts:2462-2510)
 *
 * If any FC test fails after a Phase 1c change, existing frame behavior regressed.
 */
import { describe, it, expect, vi } from 'vitest';

// Store is mocked so tests never touch data/*.json (recorderParser upserts
// auto-created locators; codegenGenerator reads LOCATORS/COMMON_DATA).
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

// generateCodegenSpec writes the spec file to tests/codegen/ — intercept fs writes.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, mkdirSync: vi.fn(), writeFileSync: vi.fn() };
});

vi.mock('../systemRunnerKey', () => ({ getSystemRunnerKey: () => 'wp1-baseline-key' }));

import * as fs from 'fs';
import { normalizeRecordedSteps, parseRecorderEvent } from '../recorderParser';
import type { RecorderEvent } from '../recorderParser';
import { generateCodegenSpec, buildLocatorExpr } from '../codegenGenerator';
import type { ScriptStep, TestScript, Project } from '../../data/types';

// ── Helpers ───────────────────────────────────────────────────────────────────

let __order = 0;
function step(keyword: string, locator: string | null = null, value: string | null = null, extra: Partial<ScriptStep> = {}): ScriptStep {
  return {
    id: `s-${++__order}`,
    order: __order,
    keyword,
    locator,
    locatorId: null,
    locatorType: locator ? 'css' : null,
    valueMode: 'static',
    value,
    testData: [],
    description: `${keyword} ${locator ?? value ?? ''}`.trim(),
    screenshot: false,
    ...extra,
  } as ScriptStep;
}

function kwList(steps: ScriptStep[]): string[] {
  return steps.map(s => (s.keyword ?? '').toUpperCase().trim());
}

const baseEvent: RecorderEvent = {
  token: 'tok', stepNum: 1, eventType: 'CLICK',
  selector: '#submit-btn', selectorType: 'css', value: '',
  smartName: 'Submit Button', tagName: 'BUTTON', url: 'https://app.test/page',
} as RecorderEvent;

function makeProject(): Project {
  return {
    id: 'proj-wp1', name: 'WP1 Baseline', appUrl: 'https://app.test',
    createdBy: 'wp1', createdAt: '', updatedAt: '',
  } as unknown as Project;
}

function makeScript(steps: ScriptStep[]): TestScript {
  return {
    id: 'script-wp1', title: 'WP1 Frame Script', projectId: 'proj-wp1',
    steps, createdBy: 'wp1', createdAt: '', updatedAt: '',
  } as unknown as TestScript;
}

function genSpec(steps: ScriptStep[]): string {
  // generateCodegenSpec returns the spec file PATH; content goes through
  // fs.writeFileSync (mocked above) — capture the written content.
  (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mockClear();
  generateCodegenSpec({
    suiteName: 'WP1 Baseline Suite',
    suiteId: 'suite-wp1',
    runId: 'wp1runid-0000-0000',
    scripts: [makeScript(steps)],
    project: makeProject(),
    environment: null,
    allFunctions: [],
  } as any);
  const calls = (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mock.calls;
  const specCall = calls.find(c => String(c[0]).endsWith('.spec.ts'));
  return String(specCall?.[1] ?? '');
}

// ── FC-1xx: NF1 — action/SWITCH_FRAME order fix ───────────────────────────────

describe('FC-1xx NF1 — fixFrameSwitchOrder (via normalizeRecordedSteps)', () => {
  it('FC-101: action immediately followed by SWITCH FRAME is swapped (frame switch first)', () => {
    const out = normalizeRecordedSteps([
      step('CLICK', '#inside-frame-btn'),
      step('SWITCH FRAME', '#frameA'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK']);
  });

  it('FC-102: SWITCH FRAME already before action is left unchanged', () => {
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#inside-frame-btn'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK']);
  });

  it('FC-103: SWITCH MAIN participates in NF1 — action followed by SWITCH MAIN is swapped (current behavior)', () => {
    const out = normalizeRecordedSteps([
      step('FILL', '#main-input', 'hello'),
      step('SWITCH MAIN'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH MAIN', 'FILL']);
  });

  it('FC-104: two frame switches in a row are not re-swapped with each other', () => {
    // Realistic shape: recorder emits SWITCH_FRAME with selector=iframe CSS (→ locator)
    // and value=frame NAME (content_script.js:151-155). Distinct names keep N9
    // (dual-locator collapse) out of the way — see FIND-101 for the anonymous-frame case.
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('SWITCH FRAME', '#frameB', 'frameB'),
      step('CLICK', '#btn-b', null, { locatorId: 'lid-b' }),
    ]);
    // NF1 leaves frame→frame pairs alone; NF2 only dedupes SAME locator
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'SWITCH FRAME', 'CLICK']);
    expect(out[0].locator).toBe('#frameA');
    expect(out[1].locator).toBe('#frameB');
  });

  it('FIND-101 (finding F-1, pinned current behavior): N9 collapses consecutive SWITCH FRAMEs to DIFFERENT anonymous frames', () => {
    // When both frames have no name/id/src, the recorder emits value='' for both.
    // N9 (dualLocatorCollapse) then sees same-keyword + same(empty)-value + different
    // locators + null locatorIds → collapses them, LOSING the second frame transition.
    // This is a genuine latent defect (nested anonymous iframes), triaged separately —
    // this test pins today's behavior and must be UPDATED when N9 gains a frame guard.
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', ''),
      step('SWITCH FRAME', '#frameB', ''),
      step('CLICK', '#btn-b', null, { locatorId: 'lid-b' }),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK']);   // #frameB transition lost
    expect(out[0].locator).toBe('#frameA');
  });

  it('FC-105: swap consumes the pair — a following action is not also swapped past the frame switch', () => {
    const out = normalizeRecordedSteps([
      step('CLICK', '#btn-1'),
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#btn-2'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK', 'CLICK']);
    expect(out[1].locator).toBe('#btn-1');
    expect(out[2].locator).toBe('#btn-2');
  });
});

// ── FC-2xx: NF2 — consecutive duplicate SWITCH FRAME dedupe ───────────────────

describe('FC-2xx NF2 — deduplicateFrameSwitches', () => {
  it('FC-201: consecutive SWITCH FRAME with identical locator is deduped to one', () => {
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA'),
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#btn'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK']);
  });

  it('FC-202: consecutive SWITCH FRAME with different locators (and distinct frame names) are both kept', () => {
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('SWITCH FRAME', '#frameB', 'frameB'),
      step('CLICK', '#btn', null, { locatorId: 'lid-btn' }),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'SWITCH FRAME', 'CLICK']);
  });

  it('FC-203: non-consecutive duplicates (action between) are NOT deduped by NF2 — NF4 handles them', () => {
    // NF4 drops the re-entry, so end state has one SWITCH FRAME; this pins the
    // combined NF2+NF4 pipeline result for the classic re-emit pattern.
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#btn'),
      step('SWITCH FRAME', '#frameA'),
      step('FILL', '#input', 'x'),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK', 'FILL']);
  });
});

// ── FC-3xx: NF4 — redundant SWITCH FRAME drop ─────────────────────────────────

describe('FC-3xx NF4 — dropRedundantFrameSwitches', () => {
  it('FC-301: re-entering the current frame is dropped (after NF1 relocates the pre-switch action)', () => {
    // Realistic: action steps carry distinct locatorIds (recorder always links/creates
    // a repo entry) — this trips N9's dual-emit guard so empty-value CLICKs on
    // different locators are NOT collapsed as recorder noise.
    // Pipeline: NF1 swaps CLICK#two/SWITCH FRAME → the re-entry becomes adjacent to
    // the run, then NF4 drops it (currentFrame already #frameA).
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#one',   null, { locatorId: 'lid-1' }),
      step('CLICK', '#two',   null, { locatorId: 'lid-2' }),
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#three', null, { locatorId: 'lid-3' }),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'CLICK', 'CLICK', 'CLICK']);
    expect(out.map(s => s.locator)).toEqual(['#frameA', '#one', '#two', '#three']);
  });

  it('FIND-102 (finding F-4, pinned current behavior): N9 collapses consecutive empty-value CLICKs on different locators when locatorIds are missing', () => {
    // N9's dual-emit guard requires DISTINCT NON-NULL locatorIds. Steps without
    // locatorIds (e.g. hand-authored or imported) lose the second CLICK.
    const out = normalizeRecordedSteps([
      step('CLICK', '#one'),
      step('CLICK', '#two'),
    ]);
    expect(kwList(out)).toEqual(['CLICK']);
    expect(out[0].locator).toBe('#one');
  });

  it('FC-302: SWITCH MAIN resets frame state — re-entry after SWITCH MAIN is kept (with NF1 relocations)', () => {
    // PINS CURRENT BEHAVIOR incl. finding F-2: NF1 swaps EVERY action that
    // immediately precedes a frame switch — including actions that legitimately
    // belong BEFORE the switch. Here CLICK#one (in-frame) is pulled behind
    // SWITCH MAIN, and CLICK#main-btn (main-frame) is pulled inside #frameA.
    // Frame membership of both actions is corrupted. Triaged separately;
    // update this test when NF1 gains a frameContext-aware guard.
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#one', null, { locatorId: 'lid-1' }),
      step('SWITCH MAIN'),
      step('CLICK', '#main-btn', null, { locatorId: 'lid-2' }),
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#two', null, { locatorId: 'lid-3' }),
    ]);
    expect(kwList(out)).toEqual([
      'SWITCH FRAME', 'SWITCH MAIN', 'CLICK', 'SWITCH FRAME', 'CLICK', 'CLICK',
    ]);
    expect(out.map(s => s.locator)).toEqual(['#frameA', null, '#one', '#frameA', '#main-btn', '#two']);
  });

  it('FC-303: switching to a DIFFERENT frame is kept — but NF1 relocates the in-frame action behind it', () => {
    // PINS CURRENT BEHAVIOR (finding F-2 second illustration): NF1 swaps
    // CLICK#one with SWITCH FRAME #frameB, so #one — recorded inside #frameA —
    // ends up AFTER the switch to #frameB in the normalized script.
    const out = normalizeRecordedSteps([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#one', null, { locatorId: 'lid-1' }),
      step('SWITCH FRAME', '#frameB', 'frameB'),
      step('CLICK', '#two', null, { locatorId: 'lid-2' }),
    ]);
    expect(kwList(out)).toEqual(['SWITCH FRAME', 'SWITCH FRAME', 'CLICK', 'CLICK']);
    const frames = out.filter(s => (s.keyword ?? '').toUpperCase().trim() === 'SWITCH FRAME');
    expect(frames.map(f => f.locator)).toEqual(['#frameA', '#frameB']);
  });
});

// ── FC-4xx: parseRecorderEvent — frame metadata propagation ───────────────────

describe('FC-4xx parseRecorderEvent — frameContext / iframeSelector propagation', () => {
  it('FC-401: event.frameContext (object shape) is copied onto the step verbatim', () => {
    const fc = { frameId: 'f1', frameName: 'checkout', frameSrc: 'https://app.test/frame' };
    const { step: s } = parseRecorderEvent({ ...baseEvent, frameContext: fc } as RecorderEvent, 'proj-wp1', 'wp1', 1);
    expect((s as any).frameContext).toEqual(fc);
  });

  it('FC-402: event.iframeSelector is copied onto the step', () => {
    const { step: s } = parseRecorderEvent({ ...baseEvent, iframeSelector: 'iframe[name="checkout"]' } as RecorderEvent, 'proj-wp1', 'wp1', 1);
    expect((s as any).iframeSelector).toBe('iframe[name="checkout"]');
  });

  it('FC-403: absent frame metadata → fields not present on the step', () => {
    const { step: s } = parseRecorderEvent({ ...baseEvent } as RecorderEvent, 'proj-wp1', 'wp1', 1);
    expect('frameContext' in (s as any)).toBe(false);
    expect('iframeSelector' in (s as any)).toBe(false);
  });

  it('FC-404: SWITCH_FRAME event maps to SWITCH FRAME keyword with no locator-repo entry', () => {
    const { step: s, locatorCreated } = parseRecorderEvent(
      { ...baseEvent, eventType: 'SWITCH_FRAME', selector: '', value: '#frameA' } as RecorderEvent,
      'proj-wp1', 'wp1', 1,
    );
    expect(s.keyword).toBe('SWITCH FRAME');
    expect(s.value).toBe('#frameA');
    expect(locatorCreated).toBe(false);
    expect(s.locatorId).toBeNull();
  });

  it('FC-405: SWITCH_MAIN event maps to SWITCH MAIN keyword', () => {
    const { step: s } = parseRecorderEvent(
      { ...baseEvent, eventType: 'SWITCH_MAIN', selector: '', value: '' } as RecorderEvent,
      'proj-wp1', 'wp1', 1,
    );
    expect(s.keyword).toBe('SWITCH MAIN');
  });

  it('FC-406: iframeSelector on a locator-bearing event is passed into the auto-created locator', () => {
    const { step: s } = parseRecorderEvent(
      { ...baseEvent, selector: '#unique-frame-btn', iframeSelector: '#frameA' } as RecorderEvent,
      'proj-wp1', 'wp1', 1,
    );
    // Locator is created through mocked upsert; the step still records the frame scope
    expect((s as any).iframeSelector).toBe('#frameA');
    expect(s.locatorId).toBeTruthy();
  });
});

// ── FC-5xx: generated spec — SWITCH FRAME/MAIN + frame stack ──────────────────

describe('FC-5xx generateCodegenSpec — SWITCH FRAME/MAIN emission + frame stack', () => {
  it('FC-501: SWITCH FRAME step emits a frameLocator const from its VALUE; element scoping comes from the frame stack via its LOCATOR', () => {
    // Current behavior: the emitted `const frame = page.frameLocator('<value>')`
    // uses the step VALUE (frame NAME per recorder shape) and is not referenced by
    // subsequent steps — the live path is the generator-side frame stack, which
    // reads `step.locator || step.value` (codegenGenerator.ts:3069).
    const spec = genSpec([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#btn'),
    ]);
    expect(spec).toContain(`page.frameLocator('frameA')`);                       // decorative const (value-based)
    expect(spec).toContain(`page.frameLocator("#frameA").locator("#btn")`);      // live scoping (locator-based stack)
  });

  it('FC-502: action step AFTER SWITCH FRAME is scoped to the frame (frameLocator root in locator expr)', () => {
    const spec = genSpec([
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#btn'),
    ]);
    // Frame stack propagates '#frameA' onto the CLICK → buildLocatorExpr root
    expect(spec).toContain(`page.frameLocator("#frameA").locator("#btn")`);
  });

  it('FC-503: action step AFTER SWITCH MAIN reverts to page root', () => {
    const spec = genSpec([
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#in-frame'),
      step('SWITCH MAIN'),
      step('CLICK', '#in-main'),
    ]);
    expect(spec).toContain(`page.frameLocator("#frameA").locator("#in-frame")`);
    expect(spec).toContain(`page.locator("#in-main")`);
    expect(spec).not.toContain(`page.frameLocator("#frameA").locator("#in-main")`);
  });

  it('FC-504: nested SWITCH FRAME pushes onto the stack → chained frameLocator', () => {
    const spec = genSpec([
      step('SWITCH FRAME', '#outer'),
      step('SWITCH FRAME', '#inner'),
      step('CLICK', '#deep-btn'),
    ]);
    expect(spec).toContain(`page.frameLocator("#outer").frameLocator("#inner").locator("#deep-btn")`);
  });

  it('FC-505: SWITCH FRAME to "_top" clears the stack (top-frame sentinel)', () => {
    const spec = genSpec([
      step('SWITCH FRAME', '#frameA'),
      step('CLICK', '#in-frame'),
      step('SWITCH FRAME', '_top'),
      step('CLICK', '#back-on-top'),
    ]);
    expect(spec).toContain(`page.locator("#back-on-top")`);
    expect(spec).not.toContain(`page.frameLocator("#frameA").locator("#back-on-top")`);
  });

  it('FC-506: step.iframeSelector (recorder-set) scopes the locator without any SWITCH FRAME step', () => {
    const spec = genSpec([
      step('CLICK', '#btn', null, { iframeSelector: 'iframe[name="pay"]' } as any),
    ]);
    expect(spec).toContain(`page.frameLocator("iframe[name=\\"pay\\"]").locator("#btn")`);
  });

  it('FC-507 (FLIPPED by MF-01): object-shaped frameContext with NO preceding SWITCH FRAME generates cleanly, scoped to page root', () => {
    // Was FIND-103 (finding F-3): the storeAs pin path passed the recorder's
    // OBJECT frameContext unguarded into buildLocatorExpr → generation crash
    // ("frameCtx.split is not a function"). MF-01 added the same
    // typeof === 'string' guard used at codegenGenerator.ts:589 to all three
    // unguarded sites (needsDiff pin, no-diff pin, debugger fcLiteral).
    // Object frameContext now behaves as "no string frame ctx" → page root.
    const spec = genSpec([
      step('CLICK', '#btn', null, { frameContext: { frameId: 'f1', frameName: null, frameSrc: null } } as any),
    ]);
    expect(spec).toContain(`page.locator("#btn")`);
    expect(spec).not.toContain('[object Object]');
  });

  it('MF-01 regression: object frameContext does not crash generateDebugSpec (fcLiteral bake-in path)', async () => {
    // Covers the third guarded site (codegenGenerator.ts:~3579): stepFc flowed
    // into `stepFc.replace(...)` when object-shaped → generation crash.
    const { generateDebugSpec } = await import('../codegenGenerator');
    (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mockClear();
    expect(() => generateDebugSpec({
      sessionId: 'wp1-mf01-session',
      script: makeScript([
        step('CLICK', '#btn', null, { frameContext: { frameId: 'f1', frameName: null, frameSrc: null } } as any),
      ]),
      project: makeProject(),
      environment: null,
      allFunctions: [],
      port: 3003,
    } as any)).not.toThrow();
    const calls = (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const dbgSpec = String(calls.find(c => String(c[0]).includes('debug-'))?.[1] ?? '');
    expect(dbgSpec).not.toContain('[object Object]');
  });

  it('MF-01 regression: object frameContext on a NO_DIFF-path step (ASSERT TEXT) also generates cleanly', () => {
    // Covers the second guarded pin site (no-diff branch, codegenGenerator.ts:~3199).
    const spec = genSpec([
      step('ASSERT TEXT', '#msg', 'Saved', { frameContext: { frameId: 'f9', frameName: null, frameSrc: null } } as any),
    ]);
    expect(spec).toContain('#msg');
    expect(spec).not.toContain('[object Object]');
  });

  it('FC-507b: object-shaped frameContext is overwritten by the frame stack when a SWITCH FRAME precedes the step (crash masked)', () => {
    const spec = genSpec([
      step('SWITCH FRAME', '#frameA', 'frameA'),
      step('CLICK', '#btn', null, { frameContext: { frameId: 'f1', frameName: null, frameSrc: null } } as any),
    ]);
    expect(spec).toContain(`page.frameLocator("#frameA").locator("#btn")`);
    expect(spec).not.toContain('[object Object]');
  });

  it('FC-508: string frameContext (legacy SWITCH_FRAME field) IS honored', () => {
    const spec = genSpec([
      step('CLICK', '#btn', null, { frameContext: '#legacyFrame' } as any),
    ]);
    expect(spec).toContain(`page.frameLocator("#legacyFrame").locator("#btn")`);
  });
});

// ── FC-6xx: generated spec — T2 heal helpers frame awareness ──────────────────

describe('FC-6xx generateCodegenSpec — T2 heal helper (__buildLoc/__tryAlts) frame plumbing', () => {
  const spec = (() => genSpec([step('CLICK', '#btn')]))();

  it('FC-601: __buildLoc accepts iframeCtx and reduces a ">>"-delimited chain to chained frameLocator', () => {
    expect(spec).toContain(`async function __buildLoc(page: any, selector: string, selectorType: string, iframeCtx?: string | null)`);
    expect(spec).toContain(`iframeCtx.split('>>')`);
    expect(spec).toContain(`.reduce((acc: any, sel: string) => acc.frameLocator(sel), page)`);
  });

  it('FC-602: __tryAlts signature carries iframeCtx (default null) and forwards it to __buildLoc', () => {
    expect(spec).toContain(`iframeCtx: string | null = null`);
    expect(spec).toContain(`__buildLoc(page, alt.selector, alt.selectorType, iframeCtx)`);
  });

  it('FC-603: __buildLoc shadow-css branch chains locators from the frame-aware root (WP-7A split-all)', () => {
    // OLD (pre-WP-7A pin — flipped by WP-7A multi-hop execution 2026-07-13; the
    // two-part host/inner form became a split-all reduce over ALL ' >>> ' hops):
    //   expect(spec).toContain(`root.locator(__shadowHost).locator(__shadowInner)`);
    expect(spec).toContain(`selector.split(' >>> ')`);
    expect(spec).toContain(`return __shadowParts.reduce((acc: any, seg: string) => acc.locator(seg), root);`);
  });

  it('FC-604: T2 dispatch passes the step iframe context into __tryAlts', () => {
    const framedSpec = genSpec([
      step('CLICK', '#btn', null, { iframeSelector: '#payFrame' } as any),
    ]);
    expect(framedSpec).toMatch(/__tryAlts\(page, \d+, 'CLICK', '', __alt_\d+, '[^']*', '[^']*', '[^']*', '[^']*', '#payFrame'\)/);
  });

  it('FC-605: T2 dispatch passes null iframe context for top-frame steps', () => {
    expect(spec).toMatch(/__tryAlts\(page, \d+, 'CLICK', '', __alt_\d+, '[^']*', '[^']*', '[^']*', '[^']*', null\)/);
  });
});

// ── FC-7xx: buildLocatorExpr direct frame matrix (bridge into WP-2) ────────────

describe('FC-7xx buildLocatorExpr — frameCtx chain handling (smoke; full matrix in WP-2)', () => {
  it('FC-701: no frameCtx → page root', () => {
    expect(buildLocatorExpr('css', '#a')).toBe(`page.locator("#a")`);
  });

  it('FC-702: single frameCtx → one frameLocator hop', () => {
    expect(buildLocatorExpr('css', '#a', '#f1')).toBe(`page.frameLocator("#f1").locator("#a")`);
  });

  it('FC-703: ">>"-chained frameCtx → chained frameLocator hops in order', () => {
    expect(buildLocatorExpr('css', '#a', '#f1 >> #f2')).toBe(`page.frameLocator("#f1").frameLocator("#f2").locator("#a")`);
  });

  it('FC-704: frameCtx + shadow-css compose (iframe → shadow)', () => {
    expect(buildLocatorExpr('shadow-css', 'my-host >>> #inner', '#f1'))
      .toBe(`page.frameLocator("#f1").locator("my-host").locator("#inner")`);
  });
});
