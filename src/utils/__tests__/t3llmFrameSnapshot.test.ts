/**
 * t3llmFrameSnapshot.test.ts — Phase 1c WP-4 (G-2)
 *
 * WP-4 extends the T3-LLM DOM snapshot (__tryT3LLMHeal in codegenGenerator.ts) to:
 *   - capture from the STEP'S FRAME (not just the main frame), reusing __buildLoc
 *   - include shadow-hosted elements for parity with the deterministic scanner
 *   - preserve snapshot size limits (300-element cap, 12000-char truncation),
 *     prompt structure, and LLM/endpoint behavior (frozen boundaries)
 *
 * All assertions are on the GENERATED SPEC STRING (these are codegen changes).
 *   TL-1xx  frame scoping of snapshot + verification
 *   TL-2xx  shadow parity + preserved caps
 *   TL-3xx  untouched LLM/endpoint/prompt/truncation surfaces
 *   TL-4xx  call-site passes the step's iframe context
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

vi.mock('../systemRunnerKey', () => ({ getSystemRunnerKey: () => 'wp4-test-key' }));

import * as fs from 'fs';
import { generateCodegenSpec } from '../codegenGenerator';

function genSpec(stepExtra: Record<string, any> = {}): string {
  (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mockClear();
  generateCodegenSpec({
    suiteName: 'WP4 Suite', suiteId: 'suite-wp4', runId: 'wp4runid-0000-0000',
    scripts: [{
      id: 'sc-wp4', title: 'WP4 Script', projectId: 'proj-wp4',
      steps: [{
        id: 's1', order: 1, keyword: 'CLICK', locator: '#btn', locatorId: 'lid-1',
        locatorType: 'css', valueMode: 'static', value: null, testData: [],
        description: 'click', screenshot: false, ...stepExtra,
      }],
    } as any],
    project: { id: 'proj-wp4', name: 'WP4', appUrl: 'https://app.test' } as any,
    environment: null, allFunctions: [],
  } as any);
  const calls = (fs.writeFileSync as unknown as ReturnType<typeof vi.fn>).mock.calls;
  return String(calls.find(c => String(c[0]).endsWith('.spec.ts'))?.[1] ?? '');
}

const spec = genSpec();
const framedSpec = genSpec({ iframeSelector: '#payFrame' });

// ── TL-1xx: frame scoping ─────────────────────────────────────────────────────

describe('TL-1xx __tryT3LLMHeal — frame-scoped snapshot + verification', () => {
  it('TL-101: signature accepts iframeCtx (default null → main frame)', () => {
    expect(spec).toContain('oldSelector: string, oldSelectorType: string, iframeCtx: string | null = null');
  });

  it('TL-102: snapshot root comes from __buildLoc body-locator scoped by iframeCtx (reuses WP-3 plumbing)', () => {
    expect(spec).toContain(`const __snapRoot = await __buildLoc(page, 'body', 'css', iframeCtx);`);
    expect(spec).toContain('__snapRoot.evaluate((bodyEl: any) => {');
    expect(spec).toContain('const doc = bodyEl.ownerDocument;');
  });

  it('TL-103: collection queries the frame document, not the global document', () => {
    // The evaluate body must key off `doc` (bodyEl.ownerDocument), never bare `document`
    const evalStart = spec.indexOf('__snapRoot.evaluate((bodyEl: any) => {');
    const evalEnd = spec.indexOf('}).catch(() => [] as any[]);', evalStart);
    const body = spec.slice(evalStart, evalEnd);
    expect(body).toContain('doc.querySelectorAll(SELECTORS)');
    expect(body).not.toMatch(/[^.]document\.querySelectorAll/);
  });

  it('TL-104: returned-selector verification is scoped to the same frame', () => {
    expect(spec).toContain('const __verifyLoc = await __buildLoc(page, result.selector, result.selectorType, iframeCtx);');
  });

  it('TL-105: old main-frame-only snapshot approach is retired (commented, not live)', () => {
    // The live snapshot now assigns from __snapRoot.evaluate; any surviving
    // `page.evaluate(() => {` for the elements snapshot must be inside a comment.
    expect(spec).toContain('const elements = await __snapRoot.evaluate((bodyEl: any) => {');
    expect(spec).toContain('OLD (pre-WP-4, main-frame + light-DOM only)');
    const liveElementsSnapshot = spec
      .split('\n')
      .find(l => l.includes('const elements = await page.evaluate(() => {') && !l.trimStart().startsWith('//'));
    expect(liveElementsSnapshot).toBeUndefined();
  });
});

// ── TL-2xx: shadow parity + caps ──────────────────────────────────────────────

describe('TL-2xx snapshot — shadow parity + preserved size limits', () => {
  it('TL-201: shadow-hosted elements are included with a host hint', () => {
    expect(spec).toContain('host.shadowRoot');
    expect(spec).toContain('shadowHost: shadowHost');
  });

  it('TL-202: shadow host selection mirrors deterministic scanner (data-testid → stable #id, skip unstable)', () => {
    expect(spec).toContain(`const dt = host.getAttribute && host.getAttribute('data-testid');`);
    expect(spec).toContain('!isDynId(host.id)');
    expect(spec).toContain('if (!hostSel) continue;');
  });

  it('TL-203: dynamic-id guard regex is correctly escaped in the OUTPUT (single-backslash \\d)', () => {
    expect(spec).toContain('/^\\d+$/.test(id)');
    expect(spec).not.toContain('/^\\\\d+$/.test(id)');
  });

  it('TL-204: 300-element cap preserved and applied to BOTH light and shadow via shared pushEl', () => {
    expect(spec).toContain('const CAP = 300;');
    expect(spec).toContain('if (results.length >= CAP) return;');
    expect(spec).toContain('results.length < CAP'); // shadow loop guard
  });

  it('TL-205: light DOM is collected before shadow (parity ordering)', () => {
    const lightIdx  = spec.indexOf('const lightNodes = Array.from(doc.querySelectorAll(SELECTORS));');
    const shadowIdx = spec.indexOf('if (!host.shadowRoot) continue;');
    expect(lightIdx).toBeGreaterThan(-1);
    expect(shadowIdx).toBeGreaterThan(lightIdx);
  });
});

// ── TL-3xx: untouched LLM/endpoint/prompt surfaces (frozen boundaries 4/5) ─────

describe('TL-3xx unchanged LLM/endpoint/truncation surfaces', () => {
  it('TL-301: 12000-char truncation preserved verbatim', () => {
    expect(spec).toContain(`snapshot.length > 12000 ? snapshot.slice(0, 12000) + '...[truncated]' : snapshot`);
  });

  it('TL-302: /api/heal-t3 endpoint + request body shape unchanged', () => {
    expect(spec).toContain(`fetch(__PLATFORM_URL + '/api/heal-t3'`);
    expect(spec).toContain('body: JSON.stringify({ locatorId, profile, snapshot: snapshotTrunc, keyword, stepOrder, runId, oldSelector, oldSelectorType, currentUrl: page.url() })');
  });

  it('TL-303: element field shape unchanged except the additive shadowHost hint', () => {
    // Spot-check the core fields the server prompt relies on are still present
    for (const f of ['tag:', 'placeholder:', 'ariaLabel:', 'role:', 'testId:', 'forAttr:', 'siblingIdx:']) {
      expect(spec).toContain(f);
    }
  });
});

// ── TL-4xx: call site ─────────────────────────────────────────────────────────

describe('TL-4xx call site passes the step iframe context', () => {
  it('TL-401: main-frame step passes null iframe ctx', () => {
    expect(spec).toMatch(/__tryT3LLMHeal\(page, 1, 'CLICK', 'lid-1', '[^']*', __t3Profile_1, '[^']*', '[^']*', '[^']*', null\)/);
  });

  it('TL-402: iframe-scoped step passes its frame selector', () => {
    expect(framedSpec).toMatch(/__tryT3LLMHeal\(page, 1, 'CLICK', 'lid-1', '[^']*', __t3Profile_1, '[^']*', '[^']*', '[^']*', '#payFrame'\)/);
  });
});
