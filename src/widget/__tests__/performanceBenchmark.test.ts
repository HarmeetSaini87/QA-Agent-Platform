/**
 * W0 Track 2 — Performance Baseline
 *
 * Establishes the v1.0 cost of the Widget Intelligence pipeline per recorded locator.
 * Does NOT optimize — only measures and asserts against generous bounds.
 * Future releases must not exceed 2× these baselines.
 *
 * Targets:
 *   buildWidgetEvidence()    < 1 ms
 *   analyzeWidget()          < 5 ms (4 providers + decision engine)
 *   Provider execution × 4  < 10 ms
 *   Decision engine alone    < 1 ms
 */
import { describe, it, expect } from 'vitest';
import { buildWidgetEvidence, emptyFrameworkHints } from '../types/widgetEvidence';
import { analyzeWidget, WIDGET_PROVIDERS }          from '../widgetAnalyzer';
import { widgetDecisionEngine }                     from '../widgetDecisionEngine';
import { DEFAULT_WIDGET_DECISION_POLICY }           from '../widgetDecisionPolicy';
import { ToggleProvider }                           from '../providers/toggleProvider';
import { StarRatingProvider }                       from '../providers/starRatingProvider';
import { MultiSelectProvider }                      from '../providers/multiSelectProvider';
import { RichTextProvider }                         from '../providers/richTextProvider';
import type { WidgetEvidence }                      from '../types/widgetEvidence';
import type { RecorderEvent }                       from '../../utils/recorderParser';

const policy = DEFAULT_WIDGET_DECISION_POLICY;
const RUNS   = 1000;

function median(arr: number[]): number {
  const sorted = arr.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function p99(arr: number[]): number {
  const sorted = arr.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.99)];
}

function buildEvent(overrides: Partial<RecorderEvent> = {}): RecorderEvent {
  return {
    token: 'bench', stepNum: 1, eventType: 'CLICK',
    selector: '#btn', selectorType: 'css', value: '',
    smartName: 'Button', tagName: 'button', url: 'https://example.com',
    ...overrides,
  } as RecorderEvent;
}

function emptyEvidence(): WidgetEvidence {
  return {
    widgetRule: null, frameworkHints: emptyFrameworkHints(),
    signals: null, detectionConfidence: 0, matchedDetectors: [],
  };
}

// ── buildWidgetEvidence ────────────────────────────────────────────────────────

describe('W0 Track 2 — buildWidgetEvidence() performance', () => {
  it('median < 1ms over 1000 calls (TOGGLE event)', () => {
    const event = buildEvent({ widgetRule: 'TOGGLE' });
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      buildWidgetEvidence(event);
      times.push(performance.now() - t0);
    }
    const med = median(times);
    const p99v = p99(times);
    console.log(`buildWidgetEvidence TOGGLE — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(1);
  });

  it('median < 1ms over 1000 calls (no widget rule)', () => {
    const event = buildEvent();
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      buildWidgetEvidence(event);
      times.push(performance.now() - t0);
    }
    const med = median(times);
    const p99v = p99(times);
    console.log(`buildWidgetEvidence NONE — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(1);
  });
});

// ── analyzeWidget() end-to-end ─────────────────────────────────────────────────

describe('W0 Track 2 — analyzeWidget() end-to-end performance', () => {
  it('CLASSIFIED path median < 5ms over 1000 calls', () => {
    const ev = emptyEvidence();
    ev.widgetRule = 'TOGGLE';
    ev.detectionConfidence = 100;
    ev.matchedDetectors = ['TOGGLE'];

    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      analyzeWidget(ev, policy);
      times.push(performance.now() - t0);
    }
    const med = median(times);
    const p99v = p99(times);
    console.log(`analyzeWidget CLASSIFIED — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(5);
  });

  it('NO_MATCH path median < 5ms over 1000 calls', () => {
    const ev = emptyEvidence();
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      analyzeWidget(ev, policy);
      times.push(performance.now() - t0);
    }
    const med = median(times);
    const p99v = p99(times);
    console.log(`analyzeWidget NO_MATCH — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(5);
  });
});

// ── Individual providers ────────────────────────────────────────────────────────

describe('W0 Track 2 — provider execution performance', () => {
  const toggleEv: WidgetEvidence = {
    widgetRule: 'TOGGLE', frameworkHints: emptyFrameworkHints(),
    signals: null, detectionConfidence: 100, matchedDetectors: ['TOGGLE'],
  };
  const starEv: WidgetEvidence = {
    widgetRule: 'STAR RATING', frameworkHints: emptyFrameworkHints(),
    signals: { ariaLabel: { value: '4 stars', provider: 'ARIA', confidence: 90 } } as any,
    detectionConfidence: 100, matchedDetectors: ['STAR RATING'],
  };
  const multiEv: WidgetEvidence = {
    widgetRule: 'MULTISELECT', frameworkHints: emptyFrameworkHints(),
    signals: null, detectionConfidence: 100, matchedDetectors: ['MULTISELECT'],
  };
  const richEv: WidgetEvidence = {
    widgetRule: 'RICH TEXT', frameworkHints: emptyFrameworkHints(),
    signals: { classTokens: { value: ['ql-editor'], provider: 'Class', confidence: 40 } } as any,
    detectionConfidence: 100, matchedDetectors: ['RICH TEXT'],
  };

  const cases = [
    { name: 'ToggleProvider',      provider: ToggleProvider,      evidence: toggleEv },
    { name: 'StarRatingProvider',  provider: StarRatingProvider,  evidence: starEv   },
    { name: 'MultiSelectProvider', provider: MultiSelectProvider, evidence: multiEv  },
    { name: 'RichTextProvider',    provider: RichTextProvider,    evidence: richEv   },
  ];

  for (const { name, provider, evidence } of cases) {
    it(`${name} median < 2ms over 1000 calls`, () => {
      const times: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        const t0 = performance.now();
        provider.analyze(evidence, policy);
        times.push(performance.now() - t0);
      }
      const med  = median(times);
      const p99v = p99(times);
      console.log(`${name} — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
      expect(med).toBeLessThan(2);
    });
  }
});

// ── Decision engine alone ───────────────────────────────────────────────────────

describe('W0 Track 2 — widgetDecisionEngine() performance', () => {
  it('median < 1ms over 1000 calls with 4 contributions', () => {
    const contributions = WIDGET_PROVIDERS
      .map(p => p.analyze({
        widgetRule: 'TOGGLE', frameworkHints: emptyFrameworkHints(),
        signals: null, detectionConfidence: 100, matchedDetectors: ['TOGGLE'],
      }, policy))
      .filter(Boolean) as any[];

    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0 = performance.now();
      widgetDecisionEngine(contributions, policy);
      times.push(performance.now() - t0);
    }
    const med  = median(times);
    const p99v = p99(times);
    console.log(`widgetDecisionEngine — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(1);
  });
});

// ── Combined recorder event overhead ───────────────────────────────────────────

describe('W0 Track 2 — combined recorder overhead per event', () => {
  it('buildWidgetEvidence + analyzeWidget combined median < 5ms', () => {
    const event = buildEvent({ widgetRule: 'TOGGLE' });
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const t0  = performance.now();
      const ev  = buildWidgetEvidence(event);
      analyzeWidget(ev, policy);
      times.push(performance.now() - t0);
    }
    const med  = median(times);
    const p99v = p99(times);
    console.log(`combined overhead — median: ${med.toFixed(4)}ms, p99: ${p99v.toFixed(4)}ms`);
    expect(med).toBeLessThan(5);
  });
});
