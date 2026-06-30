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
