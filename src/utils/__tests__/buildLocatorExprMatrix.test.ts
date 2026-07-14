/**
 * buildLocatorExprMatrix.test.ts — Phase 1c WP-2 (G-7)
 *
 * Full validation matrix for buildLocatorExpr (codegenGenerator.ts:64-125):
 *   selectorType × frameContext (none / single / '>>'-chain) × shadow-css.
 *
 * BASELINE suite — no production changes. Expected strings derived from the
 * implementation as-is; every assertion is exact-match so ANY change to
 * locator emission is caught.
 *
 * Sections:
 *   LM-1xx  selectorType coverage at page root (no frame)
 *   LM-2xx  single-frame scoping ('#f1')
 *   LM-3xx  nested-frame chain scoping ('#f1 >> #f2')
 *   LM-4xx  frameCtx edge cases (empty, whitespace segments, quoted selectors)
 *   LM-5xx  shadow-css composition incl. multi-hop CURRENT-BEHAVIOR pin (WP-7 flips)
 *   LM-6xx  parser passthrough of shadow-css multi-hop (resolves spec Open Question 2)
 */
import { describe, it, expect, vi } from 'vitest';

// Store mocked: LM-6xx parses recorder events which auto-create repo locators.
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

import { buildLocatorExpr } from '../codegenGenerator';
import { parseRecorderEvent } from '../recorderParser';
import type { RecorderEvent } from '../recorderParser';

// ── LM-1xx: selectorType coverage, page root ──────────────────────────────────

describe('LM-1xx buildLocatorExpr — selectorType matrix at page root', () => {
  it('LM-101 text → getByText exact', () => {
    expect(buildLocatorExpr('text', 'Save Draft')).toBe(`page.getByText("Save Draft", { exact: true })`);
  });

  it('LM-102 testid → getByTestId', () => {
    expect(buildLocatorExpr('testid', 'submit-btn')).toBe(`page.getByTestId("submit-btn")`);
  });

  it('LM-103 role with name → getByRole + name', () => {
    expect(buildLocatorExpr('role', 'button:Save')).toBe(`page.getByRole("button", { name: "Save" })`);
  });

  it('LM-104 role without name → getByRole only', () => {
    expect(buildLocatorExpr('role', 'button')).toBe(`page.getByRole("button")`);
  });

  it('LM-105 role name containing colons is rejoined', () => {
    expect(buildLocatorExpr('role', 'link:Terms: 2026')).toBe(`page.getByRole("link", { name: "Terms: 2026" })`);
  });

  it('LM-106 combobox special-case → CSS [role][aria-label] (PrimeNG RCA 2026-06-22)', () => {
    expect(buildLocatorExpr('role', 'combobox:Mr.')).toBe(`page.locator('[role="combobox"][aria-label="Mr."]')`);
  });

  it('LM-107 combobox-ph special-case → :has-text', () => {
    expect(buildLocatorExpr('role', 'combobox-ph:Select title')).toBe(`page.locator('[role="combobox"]:has-text("Select title")')`);
  });

  it('LM-108 xpath → locator("xpath=…") with single quotes preserved', () => {
    expect(buildLocatorExpr('xpath', `//input[@name='q']`)).toBe(`page.locator("xpath=//input[@name='q']")`);
  });

  it('LM-109 id strips a leading # (present or absent)', () => {
    expect(buildLocatorExpr('id', '#user')).toBe(`page.locator("#user")`);
    expect(buildLocatorExpr('id', 'user')).toBe(`page.locator("#user")`);
  });

  it('LM-110 name (bare) is wrapped in [name="…"]', () => {
    expect(buildLocatorExpr('name', 'user')).toBe(`page.locator("[name=\\"user\\"]")`);
  });

  it('LM-111 name already containing [name= passes through (with quote escaping)', () => {
    expect(buildLocatorExpr('name', '[name="user"]')).toBe(`page.locator("[name=\\"user\\"]")`);
  });

  it('LM-112 label strips label: prefix → getByLabel exact', () => {
    expect(buildLocatorExpr('label', 'label:Email')).toBe(`page.getByLabel("Email", { exact: true })`);
    expect(buildLocatorExpr('label', 'Email')).toBe(`page.getByLabel("Email", { exact: true })`);
  });

  it('LM-113 placeholder strips placeholder: prefix → getByPlaceholder', () => {
    expect(buildLocatorExpr('placeholder', 'placeholder:Enter email')).toBe(`page.getByPlaceholder("Enter email")`);
  });

  it('LM-114 nth with index → .nth(i); without colon → .nth(0); NaN index → .nth(0)', () => {
    expect(buildLocatorExpr('nth', '.row:2')).toBe(`page.locator(".row").nth(2)`);
    expect(buildLocatorExpr('nth', '.row')).toBe(`page.locator(".row").nth(0)`);
    expect(buildLocatorExpr('nth', '.row:x')).toBe(`page.locator(".row").nth(0)`);
  });

  it('LM-115 last → .last()', () => {
    expect(buildLocatorExpr('last', '.item')).toBe(`page.locator(".item").last()`);
  });

  it('LM-116 default/css with double quotes escaped', () => {
    expect(buildLocatorExpr('css', 'div[data-x="1"]')).toBe(`page.locator("div[data-x=\\"1\\"]")`);
  });

  it('LM-117 null/unknown selectorType falls back to css', () => {
    expect(buildLocatorExpr(null, '#a')).toBe(`page.locator("#a")`);
    expect(buildLocatorExpr('bogus-type', '#a')).toBe(`page.locator("#a")`);
  });
});

// ── LM-2xx: single frame ──────────────────────────────────────────────────────

describe('LM-2xx buildLocatorExpr — single frameCtx scoping', () => {
  const F = '#f1';

  it('LM-201 css under frame', () => {
    expect(buildLocatorExpr('css', '#a', F)).toBe(`page.frameLocator("#f1").locator("#a")`);
  });

  it('LM-202 testid under frame', () => {
    expect(buildLocatorExpr('testid', 'submit-btn', F)).toBe(`page.frameLocator("#f1").getByTestId("submit-btn")`);
  });

  it('LM-203 role under frame', () => {
    expect(buildLocatorExpr('role', 'button:Save', F)).toBe(`page.frameLocator("#f1").getByRole("button", { name: "Save" })`);
  });

  it('LM-204 xpath under frame', () => {
    expect(buildLocatorExpr('xpath', '//a[1]', F)).toBe(`page.frameLocator("#f1").locator("xpath=//a[1]")`);
  });

  it('LM-205 label under frame', () => {
    expect(buildLocatorExpr('label', 'Email', F)).toBe(`page.frameLocator("#f1").getByLabel("Email", { exact: true })`);
  });

  it('LM-206 placeholder under frame', () => {
    expect(buildLocatorExpr('placeholder', 'Enter email', F)).toBe(`page.frameLocator("#f1").getByPlaceholder("Enter email")`);
  });

  it('LM-207 nth under frame', () => {
    expect(buildLocatorExpr('nth', '.row:3', F)).toBe(`page.frameLocator("#f1").locator(".row").nth(3)`);
  });

  it('LM-208 text under frame', () => {
    expect(buildLocatorExpr('text', 'Save', F)).toBe(`page.frameLocator("#f1").getByText("Save", { exact: true })`);
  });

  it('LM-209 combobox special-case under frame', () => {
    expect(buildLocatorExpr('role', 'combobox:Mr.', F)).toBe(`page.frameLocator("#f1").locator('[role="combobox"][aria-label="Mr."]')`);
  });
});

// ── LM-3xx: nested frame chain ────────────────────────────────────────────────

describe('LM-3xx buildLocatorExpr — nested ">>"-chain frameCtx', () => {
  const F2 = '#f1 >> #f2';
  const F3 = '#f1 >> #f2 >> #f3';

  it('LM-301 css under 2-level chain', () => {
    expect(buildLocatorExpr('css', '#a', F2)).toBe(`page.frameLocator("#f1").frameLocator("#f2").locator("#a")`);
  });

  it('LM-302 css under 3-level chain (order preserved outer→inner)', () => {
    expect(buildLocatorExpr('css', '#a', F3)).toBe(`page.frameLocator("#f1").frameLocator("#f2").frameLocator("#f3").locator("#a")`);
  });

  it('LM-303 testid under 2-level chain', () => {
    expect(buildLocatorExpr('testid', 'submit-btn', F2)).toBe(`page.frameLocator("#f1").frameLocator("#f2").getByTestId("submit-btn")`);
  });

  it('LM-304 role under 2-level chain', () => {
    expect(buildLocatorExpr('role', 'button:Save', F2)).toBe(`page.frameLocator("#f1").frameLocator("#f2").getByRole("button", { name: "Save" })`);
  });

  it('LM-305 xpath under 2-level chain', () => {
    expect(buildLocatorExpr('xpath', '//a[1]', F2)).toBe(`page.frameLocator("#f1").frameLocator("#f2").locator("xpath=//a[1]")`);
  });
});

// ── LM-4xx: frameCtx edge cases ───────────────────────────────────────────────

describe('LM-4xx buildLocatorExpr — frameCtx edge cases', () => {
  it('LM-401 empty string frameCtx → page root (falsy guard)', () => {
    expect(buildLocatorExpr('css', '#a', '')).toBe(`page.locator("#a")`);
  });

  it('LM-402 null / undefined frameCtx → page root', () => {
    expect(buildLocatorExpr('css', '#a', null)).toBe(`page.locator("#a")`);
    expect(buildLocatorExpr('css', '#a', undefined)).toBe(`page.locator("#a")`);
  });

  it('LM-403 chain segments are trimmed and empty segments dropped (filter(Boolean))', () => {
    expect(buildLocatorExpr('css', '#a', ' #f1 >>  >> #f2 ')).toBe(`page.frameLocator("#f1").frameLocator("#f2").locator("#a")`);
  });

  it('LM-404 frame selector containing double quotes is escaped', () => {
    expect(buildLocatorExpr('css', '#a', 'iframe[name="pay"]')).toBe(`page.frameLocator("iframe[name=\\"pay\\"]").locator("#a")`);
  });

  it('LM-405 attribute-selector frame (recorder src fallback shape)', () => {
    expect(buildLocatorExpr('css', '#a', 'iframe[src*="/checkout"]')).toBe(`page.frameLocator("iframe[src*=\\"/checkout\\"]").locator("#a")`);
  });
});

// ── LM-5xx: shadow-css composition ────────────────────────────────────────────

describe('LM-5xx buildLocatorExpr — shadow-css × frames', () => {
  it('LM-501 shadow-css at page root → chained locators (never raw >>>)', () => {
    expect(buildLocatorExpr('shadow-css', 'my-widget >>> [data-testid="ok"]'))
      .toBe(`page.locator("my-widget").locator("[data-testid=\\"ok\\"]")`);
  });

  it('LM-502 malformed shadow-css (no separator) falls back to plain locator', () => {
    expect(buildLocatorExpr('shadow-css', 'my-widget-broken')).toBe(`page.locator("my-widget-broken")`);
  });

  it('LM-503 shadow-css under single frame (iframe → shadow)', () => {
    expect(buildLocatorExpr('shadow-css', 'my-host >>> #inner', '#f1'))
      .toBe(`page.frameLocator("#f1").locator("my-host").locator("#inner")`);
  });

  it('LM-504 shadow-css under nested frame chain', () => {
    expect(buildLocatorExpr('shadow-css', 'my-host >>> #inner', '#f1 >> #f2'))
      .toBe(`page.frameLocator("#f1").frameLocator("#f2").locator("my-host").locator("#inner")`);
  });

  // LM-505/506 FLIPPED by WP-7A (2026-07-13): multi-hop shadow chains now split on
  // ALL ' >>> ' separators → one chained .locator() per shadow hop (N-level executable).
  it('LM-505: multi-hop shadow chain → one .locator() per hop (split-all)', () => {
    // OLD (pre-WP-7A pin, first-split only):
    //   .toBe(`page.locator("host-a").locator("host-b >>> #deep")`);
    expect(buildLocatorExpr('shadow-css', 'host-a >>> host-b >>> #deep'))
      .toBe(`page.locator("host-a").locator("host-b").locator("#deep")`);
  });

  it('LM-506: multi-hop under frame → frameLocator + one .locator() per shadow hop', () => {
    // OLD (pre-WP-7A pin):
    //   .toBe(`page.frameLocator("#f1").locator("host-a").locator("host-b >>> #deep")`);
    expect(buildLocatorExpr('shadow-css', 'host-a >>> host-b >>> #deep', '#f1'))
      .toBe(`page.frameLocator("#f1").locator("host-a").locator("host-b").locator("#deep")`);
  });

  it('LM-507: 4-level shadow chain composes all hops in order', () => {
    expect(buildLocatorExpr('shadow-css', 'a >>> b >>> c >>> #x'))
      .toBe(`page.locator("a").locator("b").locator("c").locator("#x")`);
  });

  it('LM-508: single-hop shadow-css unchanged (host + inner)', () => {
    expect(buildLocatorExpr('shadow-css', 'my-host >>> #inner'))
      .toBe(`page.locator("my-host").locator("#inner")`);
  });

  it('LM-509: malformed shadow-css (no separator) still falls back to a single locator', () => {
    expect(buildLocatorExpr('shadow-css', 'lone-host')).toBe(`page.locator("lone-host")`);
  });

  it('LM-510: quote escaping preserved across hops', () => {
    expect(buildLocatorExpr('shadow-css', 'x-host >>> [data-testid="ok"]'))
      .toBe(`page.locator("x-host").locator("[data-testid=\\"ok\\"]")`);
  });
});

// ── LM-6xx: parser passthrough (spec Open Question 2) ─────────────────────────

describe('LM-6xx recorderParser — shadow-css multi-hop passthrough (resolves spec OQ-2)', () => {
  const baseEvent: RecorderEvent = {
    token: 'tok', stepNum: 1, eventType: 'CLICK',
    selector: '', selectorType: 'css', value: '',
    smartName: 'X', tagName: 'DIV', url: 'https://app.test/page',
  } as RecorderEvent;

  it('LM-601 single-hop shadow-css passes through parse unmodified', () => {
    const { step } = parseRecorderEvent(
      { ...baseEvent, selector: 'my-host >>> #inner', selectorType: 'shadow-css' } as RecorderEvent,
      'proj', 'wp2', 1,
    );
    expect(step.locator).toBe('my-host >>> #inner');
    expect(step.locatorType).toBe('shadow-css');
  });

  it('LM-602 multi-hop shadow-css passes through parse unmodified (parser is WP-7-ready; codegen is the only gap)', () => {
    const { step } = parseRecorderEvent(
      { ...baseEvent, selector: 'host-a >>> host-b >>> #deep', selectorType: 'shadow-css' } as RecorderEvent,
      'proj', 'wp2', 1,
    );
    expect(step.locator).toBe('host-a >>> host-b >>> #deep');
    expect(step.locatorType).toBe('shadow-css');
  });

  it('LM-603 normalizeRecordedSteps leaves shadow-css locators untouched', async () => {
    const { normalizeRecordedSteps } = await import('../recorderParser');
    const s = {
      id: 's1', order: 1, keyword: 'CLICK', locator: 'host-a >>> host-b >>> #deep',
      locatorId: 'lid-1', locatorType: 'shadow-css', valueMode: 'static', value: null,
      testData: [], description: 'click', screenshot: false,
    } as any;
    const out = normalizeRecordedSteps([s]);
    expect(out).toHaveLength(1);
    expect(out[0].locator).toBe('host-a >>> host-b >>> #deep');
    expect(out[0].locatorType).toBe('shadow-css');
  });
});
