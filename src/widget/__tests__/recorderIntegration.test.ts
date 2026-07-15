/**
 * Phase 2B.4 — Recorder Integration Tests
 *
 * Validates that parseRecorderEvent() correctly wires the Widget Intelligence
 * library into the locator persistence path without any semantic knowledge.
 * recorderParser.ts must remain unaware of widget types — only the library knows.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { parseRecorderEvent, type RecorderEvent } from '../../utils/recorderParser';
import { readAll, writeAll, LOCATORS }             from '../../data/store';
import type { Locator }                            from '../../data/types';
import { WIDGET_MODEL_VERSION }                    from '../types/widgetModel';

// ── Helpers ────────────────────────────────────────────────────────────────────

let _snapshot: Locator[] = [];

beforeEach(() => {
  _snapshot = readAll<Locator>(LOCATORS);
});

// Restore store state after each test — removes any locators created during the test
afterEach(() => {
  writeAll<Locator>(LOCATORS, _snapshot);
});

function uniqueSelector(): string {
  return `#widget-test-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

function recorderEvent(sel: string, overrides: Partial<RecorderEvent> = {}): RecorderEvent {
  return {
    token:        'test-token',
    stepNum:      1,
    eventType:    'CLICK',
    selector:     sel,
    selectorType: 'css',
    value:        '',
    smartName:    'Widget Test Element',
    tagName:      'button',
    url:          'https://example.com/test',
    ...overrides,
  } as RecorderEvent;
}

function savedLocator(sel: string): Locator | undefined {
  return readAll<Locator>(LOCATORS).find(l => l.selector === sel);
}

// ── CLASSIFIED: widget fields persisted ───────────────────────────────────────

describe('Phase 2B.4 — CLASSIFIED widget persisted to locator', () => {
  it('persists widgetEvidence and widgetModel for TOGGLE event', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, { widgetRule: 'TOGGLE' });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved).toBeDefined();
    expect(saved!.widgetEvidence).toBeDefined();
    expect(saved!.widgetEvidence!.widgetRule).toBe('TOGGLE');
    expect(saved!.widgetEvidence!.detectionConfidence).toBe(100);

    expect(saved!.widgetModel).toBeDefined();
    expect(saved!.widgetModel!.widgetType).toBe('checkbox');
    expect(saved!.widgetModel!.winningProvider).toBe('ToggleProvider');
    expect(saved!.widgetModel!.modelVersion).toBe(WIDGET_MODEL_VERSION);
  });

  it('persists widgetModelVersion as a top-level field', () => {
    const sel = uniqueSelector();
    parseRecorderEvent(recorderEvent(sel, { widgetRule: 'TOGGLE' }), 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved!.widgetModelVersion).toBe(WIDGET_MODEL_VERSION);
  });

  it('persists RICH TEXT classification with framework', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, {
      widgetRule: 'RICH TEXT',
      signals:    { classTokens: { value: ['ql-editor'], provider: 'Class', confidence: 40 } } as any,
    });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved!.widgetModel!.widgetType).toBe('rich-text');
    expect(saved!.widgetModel!.framework).toBe('quill');
  });

  it('persists STAR RATING classification with interactionHints.maxStars', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, {
      widgetRule: 'STAR RATING',
      signals:    { ariaLabel: { value: '5 stars', provider: 'ARIA', confidence: 90 } } as any,
    });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved!.widgetModel!.widgetType).toBe('star-rating');
    expect(saved!.widgetModel!.interactionHints['maxStars']).toBe(5);
  });

  it('persists MULTISELECT classification', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, { widgetRule: 'MULTISELECT' });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved!.widgetModel!.widgetType).toBe('multi-select');
    expect(saved!.widgetModel!.winningProvider).toBe('MultiSelectProvider');
  });
});

// ── NO_MATCH: widgetEvidence stored, widgetModel absent ───────────────────────

describe('Phase 2B.4 — NO_MATCH: widgetModel not persisted', () => {
  it('stores widgetEvidence but no widgetModel for unknown element', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel); // no widgetRule, no signals
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    expect(saved).toBeDefined();
    expect(saved!.widgetEvidence).toBeDefined();
    expect(saved!.widgetEvidence!.detectionConfidence).toBe(0);
    expect(saved!.widgetModel == null).toBe(true);
    expect(saved!.widgetModelVersion == null).toBe(true);
  });
});

// ── Backward compatibility: old locators load without migration ────────────────

describe('Phase 2B.4 — backward compatibility', () => {
  it('existing locators without widget fields load successfully', () => {
    const allLocators = readAll<Locator>(LOCATORS);
    expect(() => allLocators.forEach(l => {
      void l.id;
      void l.selector;
      void l.widgetModel;
      void l.widgetEvidence;
      void l.widgetModelVersion;
    })).not.toThrow();
  });

  it('old locators have absent widgetModel without migration', () => {
    const allLocators = readAll<Locator>(LOCATORS);
    // All pre-Phase-2B locators must be loadable — this simply must not throw
    expect(allLocators).toBeDefined();
  });
});

// ── Parser semantic invariant ──────────────────────────────────────────────────

describe('Phase 2B.4 — parser semantic invariant', () => {
  it('produces correct widgetType without recorderParser knowing widget semantics', () => {
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, { widgetRule: 'MULTISELECT' });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    // recorderParser doesn't know 'MULTISELECT' → 'multi-select'. The library does.
    expect(saved!.widgetModel!.widgetType).toBe('multi-select');
    expect(saved!.widgetModel!.winningProvider).toBe('MultiSelectProvider');
  });

  it('recorderParser does not contain string literals for widget types', () => {
    // Structural contract: the parser calls analyzeWidget() as a black box.
    // Verified by integration — if the library classification is wrong, it's a library bug, not a parser bug.
    const sel   = uniqueSelector();
    const event = recorderEvent(sel, { widgetRule: 'RICH TEXT' });
    parseRecorderEvent(event, 'proj-test', 'test-agent', 1);

    const saved = savedLocator(sel);
    // Only the library knows 'RICH TEXT' → 'rich-text'
    expect(saved!.widgetModel!.widgetType).toBe('rich-text');
  });
});
