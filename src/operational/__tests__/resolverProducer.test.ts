/**
 * resolverProducer.test.ts — Operational Platform (WP-O4)
 *
 * Second producer. Maps the engine's existing ResolutionEvent onto the frozen
 * PR-3 envelope and emits it fire-and-forget at the telemetry persistence
 * boundary.
 *
 * PRODUCER NEUTRALITY is the qualification gate (approver, 2026-07-16):
 *   Resolver Event -> Envelope -> Sink -> read back -> payload IDENTICAL.
 * The Operational Platform wraps, correlates and persists. Nothing else. RP-5xx
 * proves it against the real sink through a real file.
 *
 *   RP-1xx  ResolutionEvent -> envelope mapping
 *   RP-2xx  Correlation Law — nullable locatorId is skipped, and it is COUNTED
 *   RP-3xx  failure isolation — the engine never sees an error
 *   RP-4xx  end-to-end through the real sink
 *   RP-5xx  PRODUCER NEUTRALITY — round-trip payload identity
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import {
  toResolverEnvelope,
  emitResolverEvents,
  resolverSkipCount,
  resolverEmitCount,
  resolverSkipRate,
  resetResolverCounters,
} from '../producers/resolverProducer';
import { MemoryOperationalSink, NDJSONOperationalSink } from '../operationalSink';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';
import { UUID_V7_RE } from '../types/operationalEnvelope';
import type { ResolutionEvent } from '../../data/types';

const TS_MS = Date.UTC(2026, 6, 16, 10, 0, 0);

function event(over: Partial<ResolutionEvent> = {}): ResolutionEvent {
  return {
    timestamp:             TS_MS,
    sessionId:             'sess-1',
    executionId:           'exec-1',
    eventSchemaVersion:    1,
    resolverVersion:       '1.0.0',
    decisionPolicyVersion: 'DefaultDecisionPolicy@1',
    scorePolicyVersion:    'DefaultScorePolicy@1',
    stepId:                'step-1',
    locatorId:             'loc-1',
    pageKey:               'https://app.test/page',
    decision:              'RESOLVED',
    winnerSource:          'css',
    candidateCount:        3,
    topScore:              42,
    ambiguityGap:          10,
    recoveryStrategy:      null,
    ...over,
  } as ResolutionEvent;
}

beforeEach(() => resetResolverCounters());
afterEach(()  => vi.restoreAllMocks());

// ── RP-1xx: mapping ───────────────────────────────────────────────────────────

describe('RP-1xx ResolutionEvent -> envelope mapping', () => {
  it('RP-101: declares the resolver producer', () => {
    expect(toResolverEnvelope(event())!.producer).toBe('resolver');
  });

  it('RP-102: producerVersion reuses the payload own eventSchemaVersion, not a parallel constant', () => {
    expect(toResolverEnvelope(event({ eventSchemaVersion: 7 }))!.producerVersion).toBe(7);
  });

  it('RP-103: occurredAt is the event timestamp, not the emit clock', () => {
    vi.useFakeTimers().setSystemTime(TS_MS + 900_000);
    expect(toResolverEnvelope(event())!.occurredAt).toBe(TS_MS);
    vi.useRealTimers();
  });

  it('RP-104: resolver executionId is normalized to the neutral operationId (OQ-3)', () => {
    expect(toResolverEnvelope(event({ executionId: 'exec-42' }))!.operationId).toBe('exec-42');
  });

  it('RP-105: a null executionId stays null — never undefined or ""', () => {
    expect(toResolverEnvelope(event({ executionId: null }))!.operationId).toBeNull();
  });

  it('RP-106: stepId and pageKey pass through', () => {
    const e = toResolverEnvelope(event({ stepId: 'step-9', pageKey: '/checkout' }))!;
    expect([e.stepId, e.pageKey]).toEqual(['step-9', '/checkout']);
  });

  it('RP-107: a null pageKey is preserved', () => {
    expect(toResolverEnvelope(event({ pageKey: null }))!.pageKey).toBeNull();
  });

  it('RP-108: stamps a UUID v7 eventId via the canonical factory', () => {
    expect(toResolverEnvelope(event())!.eventId).toMatch(UUID_V7_RE);
  });

  it('RP-109: the produced envelope passes the WP-O1 validator', () => {
    expect(validateOperationalEnvelope(toResolverEnvelope(event()))).toEqual({ valid: true, errors: [] });
  });
});

// ── RP-2xx: Correlation Law ───────────────────────────────────────────────────

describe('RP-2xx Correlation Law — uncorrelatable events are skipped, and counted', () => {
  it('RP-201: a null locatorId yields no envelope', () => {
    // The Law: no event is emitted that cannot be correlated by locatorId.
    // Skipping is conformance, not a workaround.
    expect(toResolverEnvelope(event({ locatorId: null }))).toBeNull();
  });

  it('RP-202: an empty-string locatorId is treated as uncorrelatable too', () => {
    expect(toResolverEnvelope(event({ locatorId: '' }))).toBeNull();
  });

  it('RP-203: a whitespace-only locatorId is uncorrelatable', () => {
    expect(toResolverEnvelope(event({ locatorId: '   ' }))).toBeNull();
  });

  it('RP-204: skipped events are COUNTED — the loss is measurable at W0, not invisible', () => {
    const sink = new MemoryOperationalSink();
    emitResolverEvents([event({ locatorId: null }), event({ locatorId: null })], sink);
    expect(resolverSkipCount()).toBe(2);
  });

  it('RP-205: correlatable events do not increment the skip counter', () => {
    emitResolverEvents([event(), event()], new MemoryOperationalSink());
    expect(resolverSkipCount()).toBe(0);
  });

  it('RP-208: emitted events are counted — a skip count has no meaning without its denominator', () => {
    emitResolverEvents([event(), event(), event()], new MemoryOperationalSink());
    expect(resolverEmitCount()).toBe(3);
  });

  it('RP-209: skipRate is skipped / total (1 of 4 uncorrelatable = 0.25)', () => {
    emitResolverEvents(
      [event(), event({ locatorId: null }), event(), event()],
      new MemoryOperationalSink(),
    );
    expect(resolverSkipCount()).toBe(1);
    expect(resolverEmitCount()).toBe(3);
    expect(resolverSkipRate()).toBe(0.25);
  });

  it('RP-210: skipRate is 0 — not NaN — before anything is seen', () => {
    // 0/0 must never surface as NaN in a KPI: an untouched resolver has no loss.
    expect(resolverSkipRate()).toBe(0);
  });

  it('RP-211: an all-skipped batch reports a skipRate of 1', () => {
    emitResolverEvents([event({ locatorId: null }), event({ locatorId: null })], new MemoryOperationalSink());
    expect(resolverSkipRate()).toBe(1);
  });

  it('RP-212: reset clears BOTH counters, not just skips', () => {
    emitResolverEvents([event(), event({ locatorId: null })], new MemoryOperationalSink());
    resetResolverCounters();
    expect([resolverSkipCount(), resolverEmitCount(), resolverSkipRate()]).toEqual([0, 0, 0]);
  });

  it('RP-213: a sink failure still counts as emitted — the producer did its job', () => {
    // The KPI measures correlation loss at the PRODUCER, not sink health. Sink
    // failures are a different signal and must not inflate the skip rate.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitResolverEvents([event()], { emit: () => Promise.reject(new Error('x')) } as any);
    expect(resolverEmitCount()).toBe(1);
    expect(resolverSkipRate()).toBe(0);
  });

  it('RP-206: skipping is silent per-event — no console warn for an EXPECTED condition', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitResolverEvents([event({ locatorId: null })], new MemoryOperationalSink());
    expect(warn).not.toHaveBeenCalled();
  });

  it('RP-207: a skipped event never reaches the sink', () => {
    const sink = new MemoryOperationalSink();
    emitResolverEvents([event({ locatorId: null }), event({ locatorId: 'loc-ok' })], sink);
    expect(sink.events.map(e => e.locatorId)).toEqual(['loc-ok']);
  });
});

// ── RP-3xx: failure isolation ─────────────────────────────────────────────────

describe('RP-3xx failure isolation — the engine never sees an error', () => {
  it('RP-301: emitResolverEvents returns void', () => {
    expect(emitResolverEvents([event()], new MemoryOperationalSink())).toBeUndefined();
  });

  it('RP-302: a throwing sink never propagates', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const exploding = { emit: () => { throw new Error('disk on fire'); } };
    expect(() => emitResolverEvents([event()], exploding as any)).not.toThrow();
  });

  it('RP-303: a rejecting sink does not surface an unhandled rejection', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rejecting = { emit: () => Promise.reject(new Error('async boom')) };
    expect(() => emitResolverEvents([event()], rejecting as any)).not.toThrow();
    await new Promise(r => setImmediate(r));
  });

  it('RP-304: a malformed event does not stop surviving events', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sink = new MemoryOperationalSink();
    emitResolverEvents([event({ locatorId: 'a' }), null as any, event({ locatorId: 'b' })], sink);
    expect(sink.events.map(e => e.locatorId)).toEqual(['a', 'b']);
  });

  it('RP-305: an empty batch is a no-op', () => {
    const sink = new MemoryOperationalSink();
    emitResolverEvents([], sink);
    expect(sink.events).toEqual([]);
  });
});

// ── RP-4xx: end-to-end ────────────────────────────────────────────────────────

describe('RP-4xx end-to-end — Resolver -> Envelope -> Sink', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'res-prod-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  const file = () => path.join(baseDir, 'resolver', '2026', '07', '2026-07-16.ndjson');
  const read = () => fs.existsSync(file())
    ? fs.readFileSync(file(), 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l))
    : [];

  it('RP-401: lands in the RESOLVER stream — routed by the envelope, not the caller', () => {
    emitResolverEvents([event()], new NDJSONOperationalSink(baseDir));
    expect(read()).toHaveLength(1);
    expect(fs.existsSync(path.join(baseDir, 'healing'))).toBe(false);
  });

  it('RP-402: an un-awaited batch is on disk in order (sink completes synchronously)', () => {
    emitResolverEvents(
      [event({ stepId: 's1' }), event({ stepId: 's2' }), event({ stepId: 's3' })],
      new NDJSONOperationalSink(baseDir),
    );
    expect(read().map(r => r.payload.stepId)).toEqual(['s1', 's2', 's3']);
  });

  it('RP-403: an uncorrelatable event creates no stream file at all', () => {
    emitResolverEvents([event({ locatorId: null })], new NDJSONOperationalSink(baseDir));
    expect(fs.existsSync(path.join(baseDir, 'resolver'))).toBe(false);
  });
});

// ── RP-5xx: PRODUCER NEUTRALITY (the qualification gate) ──────────────────────

describe('RP-5xx producer neutrality — the platform wraps, correlates, persists. Nothing else.', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'res-neut-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  /** Resolver Event -> Envelope -> Sink -> read back. Returns the payload off disk. */
  function roundTrip(e: ResolutionEvent): any {
    emitResolverEvents([e], new NDJSONOperationalSink(baseDir));
    const f = path.join(baseDir, 'resolver', '2026', '07', '2026-07-16.ndjson');
    return JSON.parse(fs.readFileSync(f, 'utf8').trim()).payload;
  }

  it('RP-501: payload read back off disk is IDENTICAL to the resolver event', () => {
    const e = event();
    expect(roundTrip(e)).toEqual(e);
  });

  it('RP-502: neutrality holds for every decision outcome', () => {
    for (const decision of ['RESOLVED', 'AMBIGUOUS', 'NOT_FOUND', 'NEEDS_HEALING']) {
      fs.rmSync(baseDir, { recursive: true, force: true });
      fs.mkdirSync(baseDir, { recursive: true });
      const e = event({ decision });
      expect(roundTrip(e)).toEqual(e);
    }
  });

  it('RP-503: nulls survive the round trip — not coerced, dropped or defaulted', () => {
    const e = event({ pageKey: null, topScore: null, ambiguityGap: null, winnerSource: null, recoveryStrategy: null });
    const back = roundTrip(e);
    expect(back).toEqual(e);
    expect(back.pageKey).toBeNull();
    expect(back.topScore).toBeNull();
  });

  it('RP-504: resolver-owned version fields are not rewritten by the envelope', () => {
    const e = event({ resolverVersion: '9.9.9', decisionPolicyVersion: 'Custom@3', scorePolicyVersion: 'Custom@4' });
    expect(roundTrip(e)).toMatchObject({
      resolverVersion:       '9.9.9',
      decisionPolicyVersion: 'Custom@3',
      scorePolicyVersion:    'Custom@4',
    });
  });

  it('RP-505: unknown/future payload fields survive — the platform does not filter to a known schema', () => {
    const e = event({ someFutureField: { nested: [1, 2, 3] } } as any);
    expect(roundTrip(e)).toEqual(e);
  });

  it('RP-506: the producer does not mutate the caller event object', () => {
    const e    = event();
    const copy = JSON.parse(JSON.stringify(e));
    emitResolverEvents([e], new MemoryOperationalSink());
    expect(e).toEqual(copy);
  });

  it('RP-507: envelope correlation fields DUPLICATE payload data, never move it', () => {
    // The envelope lifts locatorId/stepId out for correlation, but the payload
    // must remain a complete, standalone resolver record.
    const env = toResolverEnvelope(event())!;
    expect(env.locatorId).toBe('loc-1');
    expect((env.payload as ResolutionEvent).locatorId).toBe('loc-1'); // still there
    expect((env.payload as ResolutionEvent).stepId).toBe('step-1');
    expect((env.payload as ResolutionEvent).executionId).toBe('exec-1');
  });
});
