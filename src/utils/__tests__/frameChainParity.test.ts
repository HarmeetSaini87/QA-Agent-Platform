/**
 * frameChainParity.test.ts
 *
 * Regression guard for the SH-20 "passes in Step Debugger, fails in suite run" defect.
 *
 * The two generators resolved frame context by different means: generateDebugSpec built
 * __dbgFrameStack from the SWITCH FRAME steps, while the suite generator ignored those steps
 * entirely and fell back to the locator record's stored iframeSelector. SH-20 recorded the
 * correct chain '#pact1 >> #pact3', but the shared "Click Glaf" locator record still held a
 * stale bare '#pact3' from an earlier session â€” so the suite emitted
 * page.frameLocator('#pact3'), which cannot resolve a frame nested inside #pact1.
 *
 * stampFrameChains is now the single rule both runners share.
 */

import { describe, it, expect } from 'vitest';
import { stampFrameChains, nextFrameStack } from '../codegenGenerator';
import type { ScriptStep } from '../../data/types';

let n = 0;
const step = (keyword: string, locator: string | null = null, extra: Record<string, unknown> = {}): ScriptStep => ({
  id: `s${++n}`, order: n, keyword, locator, locatorId: null, locatorType: 'css',
  valueMode: 'static', value: null, testData: [], description: keyword, screenshot: false,
  ...extra,
} as ScriptStep);

const chains = (steps: ScriptStep[]) =>
  stampFrameChains(steps)
    .filter(s => !(s.keyword ?? '').toUpperCase().startsWith('SWITCH'))
    .map(s => (s as any)._frameChain);

describe('stampFrameChains â€” one frame rule for both generators', () => {
  it('applies the recorded chain to following steps (the SH-20 case)', () => {
    const out = chains([
      step('FILL',  'enter name'),
      step('SWITCH FRAME', '#pact1'),
      step('FILL',  'jex'),
      step('SWITCH FRAME', '#pact1 >> #pact3'),
      step('CLICK', 'input[type="text"]'),
    ]);
    expect(out).toEqual([null, '#pact1', '#pact1 >> #pact3']);
  });

  it('REPLACES rather than nests â€” switches carry absolute chains', () => {
    const out = chains([
      step('SWITCH FRAME', '#pact1'),
      step('CLICK', 'a'),
      step('SWITCH FRAME', '#pact1 >> #pact3'),
      step('CLICK', 'b'),
      step('SWITCH FRAME', '#pact1'),   // back out of the nested frame
      step('CLICK', 'c'),
    ]);
    expect(out).toEqual(['#pact1', '#pact1 >> #pact3', '#pact1']);
  });

  it('SWITCH MAIN yields an explicit null, not undefined', () => {
    const out = stampFrameChains([
      step('SWITCH FRAME', '#pact1'),
      step('CLICK', 'a'),
      step('SWITCH MAIN'),
      step('FILL', 'main-field'),
    ]);
    const last = out[out.length - 1] as any;
    expect(last._frameChain).toBeNull();
    expect('_frameChain' in last).toBe(true);   // explicit â€” must NOT fall back to the store
  });

  it('treats _top / top as a return to the main frame', () => {
    const out = chains([
      step('SWITCH FRAME', '#pact1'),
      step('CLICK', 'a'),
      step('SWITCH FRAME', '_top'),
      step('CLICK', 'b'),
    ]);
    expect(out).toEqual(['#pact1', null]);
  });

  it('leaves scripts without any SWITCH FRAME completely untouched', () => {
    const input = [step('FILL', 'a'), step('CLICK', 'b')];
    const out = stampFrameChains(input);
    expect(out).toBe(input);                                  // same reference â€” no rewrite
    expect(out.every(s => !('_frameChain' in (s as any)))).toBe(true);
  });
});

// â”€â”€ nextFrameStack â€” the single rule shared by both generators â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

describe('nextFrameStack - absolute replaces, known unwinds, unknown pushes', () => {
  it('ABSOLUTE: a >> chain replaces the stack (no double-counting)', () => {
    expect(nextFrameStack(['#pact1'], '#pact1 >> #pact3')).toEqual(['#pact1', '#pact3']);
  });

  it('PUSH: a bare unseen target nests one level (legacy/manual contract, FC-504)', () => {
    expect(nextFrameStack(['#outer'], '#inner')).toEqual(['#outer', '#inner']);
  });

  it('UNWIND: a bare target already in the stack returns to that ancestor', () => {
    expect(nextFrameStack(['#pact1', '#pact3'], '#pact1')).toEqual(['#pact1']);
  });

  it('re-emitting the SAME absolute chain is idempotent (stray/duplicate switches)', () => {
    const once = nextFrameStack([], '#pact1 >> #pact3');
    expect(nextFrameStack(once, '#pact1 >> #pact3')).toEqual(once);
  });

  it('_top / top / empty clears to the main frame', () => {
    expect(nextFrameStack(['#a', '#b'], '_top')).toEqual([]);
    expect(nextFrameStack(['#a'], '')).toEqual([]);
  });
});

