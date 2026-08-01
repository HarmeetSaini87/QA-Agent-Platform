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
