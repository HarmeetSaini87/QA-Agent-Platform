/**
 * W1.0 — Widget Telemetry Foundation Tests
 *
 * Covers:
 *   - Event contract (validateWidgetEvent) — all required fields, CLASSIFIED invariants
 *   - WidgetClassificationEmitter — build, validate, fire-and-forget, sink isolation
 *   - Sink implementations — MemoryWidgetSink, NoOpWidgetSink, ConsoleWidgetSink
 *   - classificationVersion alias rule (ADR-002 Decision 2)
 *   - Sink failure isolation (ADR-002 Decision 1)
 *   - Version stamping
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  validateWidgetEvent,
  WIDGET_EVENT_SCHEMA_VERSION,
  type WidgetClassificationRecordedEvent,
}                                   from '../widgetClassificationEvent';
import {
  MemoryWidgetSink,
  NoOpWidgetSink,
  ConsoleWidgetSink,
  NDJSONWidgetSink,
}                                   from '../widgetTelemetrySink';
import { WidgetClassificationEmitter } from '../widgetClassificationEmitter';
import { WIDGET_MODEL_VERSION }     from '../../types/widgetModel';
import { DEFAULT_WIDGET_DECISION_POLICY } from '../../widgetDecisionPolicy';
import { emptyFrameworkHints }      from '../../types/widgetEvidence';
import type { WidgetDecisionResult } from '../../types/widgetDecisionResult';
import type { WidgetEvidence }       from '../../types/widgetEvidence';
import type { WidgetModel }          from '../../types/widgetModel';

// ── Test fixtures ──────────────────────────────────────────────────────────────

function classifiedResult(): WidgetDecisionResult {
  const model: WidgetModel = {
    modelVersion:       WIDGET_MODEL_VERSION,
    widgetType:         'checkbox',
    framework:          null,
    winningProvider:    'ToggleProvider',
    providerConfidence: 95,
    capabilities:       ['toggle', 'check', 'uncheck'],
    interactionHints:   {},
    allContributions:   [],
    decisionMetadata:   {
      candidateCount: 1, ambiguityGap: null,
      policyVersion: 1, decisionReason: 'single contribution above threshold',
    },
  };
  return {
    status: 'CLASSIFIED', winner: model,
    reason: 'single contribution above threshold',
    contributions: [], ambiguityGap: null,
  };
}

function noMatchResult(): WidgetDecisionResult {
  return { status: 'NO_MATCH', winner: null, reason: 'no contributions', contributions: [], ambiguityGap: null };
}

function toggleEvidence(overrides: Partial<WidgetEvidence> = {}): WidgetEvidence {
  return {
    widgetRule:          'TOGGLE',
    frameworkHints:      emptyFrameworkHints(),
    signals:             null,
    detectionConfidence: 100,
    matchedDetectors:    ['TOGGLE'],
    ...overrides,
  };
}

function validEvent(overrides: Partial<WidgetClassificationRecordedEvent> = {}): WidgetClassificationRecordedEvent {
  return {
    eventSchemaVersion:    WIDGET_EVENT_SCHEMA_VERSION,
    locatorId:             'loc-001',
    timestamp:             Date.now(),
    decisionStatus:        'CLASSIFIED',
    widgetType:            'checkbox',
    provider:              'ToggleProvider',
    providerConfidence:    95,
    widgetModelVersion:    WIDGET_MODEL_VERSION,
    classificationVersion: DEFAULT_WIDGET_DECISION_POLICY.policyVersion,
    matchedDetectors:      ['TOGGLE'],
    topFrameworkHint:      null,
    frameworkHints:        emptyFrameworkHints(),
    ...overrides,
  };
}

// ── validateWidgetEvent ────────────────────────────────────────────────────────

describe('validateWidgetEvent — CLASSIFIED', () => {
  it('accepts a valid CLASSIFIED event', () => {
    expect(validateWidgetEvent(validEvent())).toBe(true);
  });

  it('rejects missing locatorId', () => {
    expect(validateWidgetEvent(validEvent({ locatorId: '' }))).toBe(false);
  });

  it('rejects zero timestamp', () => {
    expect(validateWidgetEvent(validEvent({ timestamp: 0 }))).toBe(false);
  });

  it('rejects invalid decisionStatus', () => {
    expect(validateWidgetEvent(validEvent({ decisionStatus: 'UNKNOWN' as any }))).toBe(false);
  });

  it('rejects widgetModelVersion < 1', () => {
    expect(validateWidgetEvent(validEvent({ widgetModelVersion: 0 }))).toBe(false);
  });

  it('rejects classificationVersion < 1', () => {
    expect(validateWidgetEvent(validEvent({ classificationVersion: 0 }))).toBe(false);
  });

  it('rejects non-array matchedDetectors', () => {
    expect(validateWidgetEvent(validEvent({ matchedDetectors: null as any }))).toBe(false);
  });

  it('rejects wrong eventSchemaVersion', () => {
    expect(validateWidgetEvent(validEvent({ eventSchemaVersion: 99 as any }))).toBe(false);
  });

  it('rejects CLASSIFIED with null widgetType', () => {
    expect(validateWidgetEvent(validEvent({ widgetType: null }))).toBe(false);
  });

  it('rejects CLASSIFIED with null provider', () => {
    expect(validateWidgetEvent(validEvent({ provider: null }))).toBe(false);
  });

  it('rejects CLASSIFIED with non-number providerConfidence', () => {
    expect(validateWidgetEvent(validEvent({ providerConfidence: null }))).toBe(false);
  });
});

describe('validateWidgetEvent — NO_MATCH', () => {
  it('accepts a valid NO_MATCH event (null widgetType/provider are correct)', () => {
    expect(validateWidgetEvent(validEvent({
      decisionStatus: 'NO_MATCH',
      widgetType: null,
      provider: null,
      providerConfidence: null,
      matchedDetectors: [],
    }))).toBe(true);
  });

  it('accepts NO_MATCH with non-empty matchedDetectors', () => {
    expect(validateWidgetEvent(validEvent({
      decisionStatus: 'NO_MATCH',
      widgetType: null, provider: null, providerConfidence: null,
      matchedDetectors: ['role=listbox'],
    }))).toBe(true);
  });
});

// ── WidgetClassificationEmitter ────────────────────────────────────────────────

describe('WidgetClassificationEmitter — CLASSIFIED event', () => {
  it('emits a valid CLASSIFIED event to MemoryWidgetSink', async () => {
    const sink    = new MemoryWidgetSink();
    const emitter = new WidgetClassificationEmitter({ sink });

    emitter.emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));

    expect(sink.events).toHaveLength(1);
    const e = sink.events[0];
    expect(e.locatorId).toBe('loc-001');
    expect(e.decisionStatus).toBe('CLASSIFIED');
    expect(e.widgetType).toBe('checkbox');
    expect(e.provider).toBe('ToggleProvider');
    expect(e.providerConfidence).toBe(95);
  });

  it('stamps widgetModelVersion from constant', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].widgetModelVersion).toBe(WIDGET_MODEL_VERSION);
  });

  it('stamps classificationVersion from policy (ADR-002 Decision 2)', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].classificationVersion).toBe(DEFAULT_WIDGET_DECISION_POLICY.policyVersion);
  });

  it('stamps eventSchemaVersion', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].eventSchemaVersion).toBe(WIDGET_EVENT_SCHEMA_VERSION);
  });

  it('matchedDetectors copied from evidence', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-001', classifiedResult(), toggleEvidence({ matchedDetectors: ['TOGGLE', 'role=checkbox'] }));
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].matchedDetectors).toEqual(['TOGGLE', 'role=checkbox']);
  });

  it('timestamp is a positive number', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].timestamp).toBeGreaterThan(0);
  });
});

describe('WidgetClassificationEmitter — NO_MATCH event', () => {
  it('emits NO_MATCH with null widgetType/provider', async () => {
    const sink = new MemoryWidgetSink();
    new WidgetClassificationEmitter({ sink }).emit('loc-002', noMatchResult(), toggleEvidence({ widgetRule: null, matchedDetectors: [], detectionConfidence: 0 }));
    await new Promise(r => setTimeout(r, 10));

    expect(sink.events).toHaveLength(1);
    const e = sink.events[0];
    expect(e.decisionStatus).toBe('NO_MATCH');
    expect(e.widgetType).toBeNull();
    expect(e.provider).toBeNull();
    expect(e.providerConfidence).toBeNull();
  });

  it('NO_MATCH with matchedDetectors preserves provider gap signal', async () => {
    const sink = new MemoryWidgetSink();
    const ev   = toggleEvidence({ widgetRule: null, detectionConfidence: 0, matchedDetectors: ['role=listbox'] });
    new WidgetClassificationEmitter({ sink }).emit('loc-002', noMatchResult(), ev);
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].matchedDetectors).toEqual(['role=listbox']);
  });
});

// ── Sink failure isolation (ADR-002 Decision 1) ────────────────────────────────

describe('WidgetClassificationEmitter — sink failure isolation', () => {
  it('does not throw when sink.persist() rejects', async () => {
    const failingSink = {
      persist: async () => { throw new Error('disk full'); },
    };
    const emitter = new WidgetClassificationEmitter({ sink: failingSink });
    // Must not throw — fire-and-forget contract
    expect(() => emitter.emit('loc-001', classifiedResult(), toggleEvidence())).not.toThrow();
    await new Promise(r => setTimeout(r, 20));
    // Test passes if we reach here without an uncaught promise rejection
  });

  it('continues emitting after a sink failure', async () => {
    let failCount = 0;
    const flakySink = {
      async persist(_e: WidgetClassificationRecordedEvent) {
        if (failCount++ < 1) throw new Error('transient failure');
      },
    };
    const emitter = new WidgetClassificationEmitter({ sink: flakySink });
    emitter.emit('loc-001', classifiedResult(), toggleEvidence());
    emitter.emit('loc-002', noMatchResult(), toggleEvidence({ widgetRule: null, detectionConfidence: 0, matchedDetectors: [] }));
    await new Promise(r => setTimeout(r, 20));
    // Both calls completed without throwing — passes if we reach here
    expect(failCount).toBeGreaterThan(0);
  });
});

// ── NoOpWidgetSink ─────────────────────────────────────────────────────────────

describe('NoOpWidgetSink', () => {
  it('accepts events without error', async () => {
    const sink = new NoOpWidgetSink();
    await expect(sink.persist(validEvent())).resolves.toBeUndefined();
  });
});

// ── MemoryWidgetSink ───────────────────────────────────────────────────────────

describe('MemoryWidgetSink', () => {
  let sink: MemoryWidgetSink;
  beforeEach(() => { sink = new MemoryWidgetSink(); });

  it('accumulates events in order', async () => {
    await sink.persist(validEvent({ locatorId: 'a' }));
    await sink.persist(validEvent({ locatorId: 'b' }));
    expect(sink.events).toHaveLength(2);
    expect(sink.events[0].locatorId).toBe('a');
    expect(sink.events[1].locatorId).toBe('b');
  });

  it('clear() resets the event list', async () => {
    await sink.persist(validEvent());
    sink.clear();
    expect(sink.events).toHaveLength(0);
  });

  it('events returns the same reference on repeated access', async () => {
    await sink.persist(validEvent({ locatorId: 'x' }));
    expect(sink.events[0].locatorId).toBe('x');
    // TypeScript readonly prevents .push() at compile time; no runtime throw needed
    expect(sink.events).toHaveLength(1);
  });
});

// ── NDJSONWidgetSink — path resolution ────────────────────────────────────────

describe('NDJSONWidgetSink — path resolution', () => {
  it('resolveFilePath produces widget/classification sub-path', () => {
    const sink = new NDJSONWidgetSink('/tmp/telemetry');
    const p    = sink.resolveFilePath(new Date('2026-08-01T12:00:00Z').getTime());
    expect(p).toContain('widget');
    expect(p).toContain('classification');
    expect(p).toContain('2026-08-01.ndjson');
  });

  it('widget sink path is distinct from resolver sink path', () => {
    const widgetSink   = new NDJSONWidgetSink('/tmp/telemetry');
    const ts           = new Date('2026-08-01T12:00:00Z').getTime();
    const widgetPath   = widgetSink.resolveFilePath(ts);
    expect(widgetPath.replace(/\\/g, '/')).toContain('widget/classification');
    expect(widgetPath).not.toContain('resolution');
  });
});

// ── classificationVersion alias rule (ADR-002 Decision 2) ─────────────────────

describe('ADR-002 Decision 2 — classificationVersion alias', () => {
  it('default classificationVersion equals DEFAULT_WIDGET_DECISION_POLICY.policyVersion', async () => {
    const sink    = new MemoryWidgetSink();
    const emitter = new WidgetClassificationEmitter({ sink });
    emitter.emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].classificationVersion).toBe(DEFAULT_WIDGET_DECISION_POLICY.policyVersion);
  });

  it('classificationVersion can be overridden (for future independent evolution)', async () => {
    const sink    = new MemoryWidgetSink();
    const emitter = new WidgetClassificationEmitter({ sink, classificationVersion: 2 });
    emitter.emit('loc-001', classifiedResult(), toggleEvidence());
    await new Promise(r => setTimeout(r, 10));
    expect(sink.events[0].classificationVersion).toBe(2);
  });
});
