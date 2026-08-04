/**
 * shadowBridge.test.ts
 *
 * Guards the invariants documented in shadowBridge.ts. This adapter is called from EVERY
 * generated step that carries a locatorId, so a throw here would break every test the
 * platform runs. The Legacy no-op path is the safety-critical one: it is what ships while
 * the Resolution Platform is in qualification.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { evaluate } from '../shadowBridge';

const ORIGINAL_MODE = process.env.RESOLVER_MODE;

afterEach(() => {
  if (ORIGINAL_MODE === undefined) delete process.env.RESOLVER_MODE;
  else process.env.RESOLVER_MODE = ORIGINAL_MODE;
});

const params = (over: Partial<Parameters<typeof evaluate>[0]> = {}) => ({
  locatorId:    'does-not-exist',
  selector:     '#foo',
  selectorType: 'css',
  keyword:      'CLICK',
  page:         undefined as unknown,
  ...over,
});

describe('shadowBridge.evaluate — Legacy no-op invariant', () => {
  it('returns undefined and does not throw when RESOLVER_MODE is unset', () => {
    delete process.env.RESOLVER_MODE;
    expect(() => evaluate(params())).not.toThrow();
    expect(evaluate(params())).toBeUndefined();
  });

  it('is a no-op in explicit Legacy mode, even with a null page and junk ids', () => {
    process.env.RESOLVER_MODE = 'Legacy';
    expect(() => evaluate(params({ page: null, locatorId: '', selector: '' }))).not.toThrow();
  });

  it('is a no-op for any unrecognised mode string (fails closed, never open)', () => {
    process.env.RESOLVER_MODE = 'Resolver';   // post-qualification only — must NOT run yet
    expect(() => evaluate(params())).not.toThrow();
    process.env.RESOLVER_MODE = 'garbage';
    expect(() => evaluate(params())).not.toThrow();
  });
});

describe('shadowBridge.evaluate — Shadow mode safety', () => {
  it('skips silently when the locator has no stored signals', () => {
    process.env.RESOLVER_MODE = 'Shadow';
    // Unknown locatorId => record lookup misses => must return before touching the page.
    expect(() => evaluate(params())).not.toThrow();
  });

  it('never throws synchronously even with an unusable page object', () => {
    process.env.RESOLVER_MODE = 'Shadow';
    expect(() => evaluate(params({ page: {} }))).not.toThrow();
    expect(() => evaluate(params({ page: null }))).not.toThrow();
  });

  it('returns synchronously (void) — callers never await it', () => {
    process.env.RESOLVER_MODE = 'Shadow';
    const r = evaluate(params());
    expect(r).toBeUndefined();
  });
});
