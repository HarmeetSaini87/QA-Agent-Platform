/**
 * recorderParser.test.ts
 *
 * Unit tests for normalizeRecordedSteps() in recorderParser.ts.
 * Each test constructs minimal ScriptStep objects and verifies normalization rules.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { normalizeRecordedSteps } from '../recorderParser';
import type { ScriptStep } from '../../data/types';

// ── Test helper ───────────────────────────────────────────────────────────────

let _order = 0;

function makeStep(overrides: {
  keyword:   string;
  locator?:  string;
  locatorId?: string;
  value?:    string;
}): ScriptStep {
  _order += 1;
  return {
    id:          `step-${_order}`,
    order:       _order,
    keyword:     overrides.keyword,
    locator:     overrides.locator ?? null,
    locatorId:   overrides.locatorId ?? null,
    locatorType: 'css',
    valueMode:   'static',
    value:       overrides.value ?? null,
    testData:    [],
    description: overrides.keyword,
    screenshot:  false,
  };
}

// Reset order counter between tests
beforeEach(() => {
  _order = 0;
});

// ── N17 — CLICK cluster before RICH TEXT on same locator ──────────────────────

describe('N17 — CLICK cluster before RICH TEXT on same locator', () => {
  it('drops single CLICK immediately before RICH TEXT on same locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('RICH TEXT');
  });

  it('drops CLICK cluster (two CLICKs) before RICH TEXT on same locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('RICH TEXT');
  });

  it('does NOT drop CLICK on a different locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#toolbar-btn' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    expect(normalizeRecordedSteps(steps)).toHaveLength(2);
  });

  it('does NOT drop CLICK that appears AFTER RICH TEXT on same locator', () => {
    const steps = [
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(2);
    expect(result[0].keyword).toBe('RICH TEXT');
    expect(result[1].keyword).toBe('CLICK');
  });
});

// ── N2a regression after widget engine ───────────────────────────────────────

describe('N2a regression after widget engine', () => {
  it('still drops PrimeNG session-id clicks even after widget engine reroutes primary interaction', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',       locator: '#pn_id_7_panel' }),
      makeStep({ keyword: 'DATE PICKER', locator: 'p-calendar[formcontrolname="dob"]', value: '01/01/2025' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('DATE PICKER');
  });
});

// ── SH-11 RCA — HOVER wedge defeats N5 + coverage gaps (editing keys, incidental hover) ──
// Repro of the "Noisy Steps Test": a focus-CLICK before a FILL survived because an incidental
// HOVER (from aggressive G4 capture) was interleaved between them and broke N5's forward scan;
// the interleaved HOVER and a Backspace edit-key also had no cleanup rule.

describe('SH-11 recorder noise — HOVER wedge + editing keys', () => {
  it('drops focus-CLICK before FILL even when a HOVER is interleaved, plus the HOVER and edit-keys', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#email' }),                        // focus click (noise)
      makeStep({ keyword: 'PRESS KEY', locator: '#email',    value: 'Backspace' }), // editing keystroke (noise)
      makeStep({ keyword: 'HOVER',     locator: '#password' }),                     // incidental hover — the wedge
      makeStep({ keyword: 'FILL',      locator: '#email',    value: 'a@b.com' }),
      makeStep({ keyword: 'FILL',      locator: '#password', value: 'pw' }),
      makeStep({ keyword: 'CLICK',     locator: '#submit' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result.map(s => s.keyword)).toEqual(['FILL', 'FILL', 'CLICK']);
    expect(result.map(s => s.locator)).toEqual(['#email', '#password', '#submit']);
  });

  it('drops pure editing/navigation keys but keeps meaningful keys (Enter/Tab/Escape)', () => {
    const steps = [
      makeStep({ keyword: 'PRESS KEY', locator: '#f', value: 'Backspace' }),
      makeStep({ keyword: 'PRESS KEY', locator: '#f', value: 'ArrowLeft' }),
      makeStep({ keyword: 'PRESS KEY', locator: '#f', value: 'Delete' }),
      makeStep({ keyword: 'PRESS KEY', locator: '#f', value: 'Enter' }),
      makeStep({ keyword: 'PRESS KEY', locator: '#f', value: 'Tab' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result.map(s => s.value)).toEqual(['Enter', 'Tab']);
  });

  it('keeps a HOVER that reveals a DIFFERENT element then clicked (legit hover-menu pattern)', () => {
    const steps = [
      makeStep({ keyword: 'HOVER', locator: '#menu-trigger' }),
      makeStep({ keyword: 'CLICK', locator: '#menu-item' }),   // different locator → hover preserved
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result.map(s => s.keyword)).toEqual(['HOVER', 'CLICK']);
  });
});

// ── NF1b — frame switches rebuilt from each step's iframeSelector ─────────────
// Regression: SH-16 on selectorshub.com/iframe-in-shadow-dom/.
// Verified DOM: #jex + #connect live in #pact1; #glaf + #close live in
// #pact1 >> #pact3 (/input-box-copy/); "enter name" is in the main frame.

function frameStep(keyword: string, locator: string, iframeSelector: string | null): ScriptStep {
  const s: any = makeStep({ keyword, locator });
  if (iframeSelector) s.iframeSelector = iframeSelector;
  return s as ScriptStep;
}

describe("NF1b - frame switches rebuilt from each step's iframeSelector", () => {
  it('emits a SWITCH FRAME back to #pact1 when returning from #pact3', () => {
    const steps = [
      // Distinct locators per step: CLICK+FILL on the SAME locator is collapsed by
      // N5 (focus-click noise), which would mask what this test is checking.
      // Every step distinguishable: CLICK+FILL on the same locator is collapsed by N5,
      // and two consecutive same-keyword steps sharing a value are collapsed by N9
      // (dual-locator collapse) -- either would mask what this test checks.
      frameStep('FILL',  'enter name', null),
      frameStep('CLICK', 'connect',    '#pact1'),
      frameStep('FILL',  'glaf',       '#pact1 >> #pact3'),
      frameStep('FILL',  'jex',        '#pact1'),   // back to pact1 - recorder emitted nothing
    ];
    steps[2].value = 'g1';
    steps[3].value = 'j1';
    const out = normalizeRecordedSteps(steps);
    const shape = out.map(s => `${s.keyword}:${s.locator ?? ''}`);
    expect(shape).toEqual([
      'FILL:enter name',
      'SWITCH FRAME:#pact1',
      'CLICK:connect',
      'SWITCH FRAME:#pact1 >> #pact3',
      'FILL:glaf',
      'SWITCH FRAME:#pact1',
      'FILL:jex',
    ]);
  });

  it('discards the recorder stray switch that preceded a step in another frame', () => {
    const steps = [
      frameStep('CLICK', 'jex', '#pact1'),
      makeStep({ keyword: 'SWITCH FRAME', locator: '#pact3' }), // stray, wrong frame
      frameStep('FILL',  'jex', '#pact1'),                      // still in pact1
    ];
    const out = normalizeRecordedSteps(steps);
    expect(out.map(s => s.keyword)).toEqual(['SWITCH FRAME', 'CLICK', 'FILL']);
    expect(out.filter(s => s.keyword === 'SWITCH FRAME').every(s => s.locator === '#pact1')).toBe(true);
  });

  it('emits SWITCH MAIN when leaving a frame for a main-frame step', () => {
    const steps = [
      frameStep('CLICK', 'jex',        '#pact1'),
      frameStep('FILL',  'enter name', null),
    ];
    const out = normalizeRecordedSteps(steps);
    expect(out.map(s => s.keyword)).toEqual(['SWITCH FRAME', 'CLICK', 'SWITCH MAIN', 'FILL']);
  });

  it('leaves recordings without iframeSelector untouched (back-compat)', () => {
    const steps = [
      makeStep({ keyword: 'SWITCH FRAME', locator: '#pact1' }),
      makeStep({ keyword: 'CLICK',        locator: '#jex'   }),
    ];
    const out = normalizeRecordedSteps(steps);
    expect(out.map(s => s.keyword)).toEqual(['SWITCH FRAME', 'CLICK']);
  });

  it('renumbers order after inserting synthesized switches', () => {
    const steps = [
      frameStep('FILL',  'enter name', null),
      frameStep('CLICK', 'jex',        '#pact1'),
    ];
    const out = normalizeRecordedSteps(steps);
    expect(out.map(s => s.order)).toEqual([1, 2, 3]);
  });
});

// ── N9 frame guard — cross-frame steps must never collapse ───────────────────

describe('N9 frame guard - steps in different frames are never dual-emit', () => {
  it('keeps two FILLs with the SAME value when they are in different frames', () => {
    const a: any = makeStep({ keyword: 'FILL', locator: 'jex',  value: 'test' });
    const b: any = makeStep({ keyword: 'FILL', locator: 'glaf', value: 'test' });
    a.iframeSelector = '#pact1';
    b.iframeSelector = '#pact1 >> #pact3';
    const out = normalizeRecordedSteps([a, b] as ScriptStep[]);
    expect(out.filter(s => s.keyword === 'FILL').map(s => s.locator)).toEqual(['jex', 'glaf']);
  });

  it('still collapses a genuine dual-emit within the SAME frame', () => {
    const a: any = makeStep({ keyword: 'FILL', locator: '//*[@id="jex"]', value: 'test' });
    const b: any = makeStep({ keyword: 'FILL', locator: '#jex',           value: 'test' });
    a.locatorType = 'xpath';
    a.iframeSelector = '#pact1';
    b.iframeSelector = '#pact1';
    const out = normalizeRecordedSteps([a, b] as ScriptStep[]);
    const fills = out.filter(s => s.keyword === 'FILL');
    expect(fills).toHaveLength(1);
    expect(fills[0].locator).toBe('#jex');   // non-XPath wins
  });

  it('keeps a main-frame step and an in-frame step sharing a value', () => {
    const a: any = makeStep({ keyword: 'FILL', locator: 'enter name', value: 'x' });
    const b: any = makeStep({ keyword: 'FILL', locator: 'jex',        value: 'x' });
    b.iframeSelector = '#pact1';
    const out = normalizeRecordedSteps([a, b] as ScriptStep[]);
    expect(out.filter(s => s.keyword === 'FILL')).toHaveLength(2);
  });
});
