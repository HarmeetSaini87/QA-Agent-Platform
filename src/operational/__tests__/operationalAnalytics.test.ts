/**
 * operationalAnalytics.test.ts — Operational Platform (WP-O7)
 *
 * Qualification for operational analytics — the aggregation layer PR-3 §8b
 * reserves above the index:
 *
 *   Locator -> Operational Events (3 streams) -> Operational Index -> [ Analytics ]
 *
 * PAYLOAD AUTHORITY LAW: analytics never reads a producer payload field. Every
 * producer-specific dimension (tier, decision, winnerSource) is asserted THROUGH
 * the registered extractors, which is why registerDefaultExtractors() runs in
 * beforeEach — an unregistered process would report no dimensions at all.
 *
 * DERIVED ARTIFACT LAW: nothing here writes. OA-5xx enforces it.
 *
 *   OA-1xx  healing aggregation
 *   OA-2xx  resolver aggregation + injected producer KPI
 *   OA-3xx  cross-producer locator health (the Correlation Law's payoff)
 *   OA-4xx  the service boundary (disk + process counters)
 *   OA-5xx  laws: purity, read-only, rebuildability
 *   OA-6xx  the empty-state contract
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import { makeOperationalEnvelope } from '../operationalEnvelopeFactory';
import { buildOperationalIndex } from '../index/indexBuilder';
import { registerDefaultExtractors } from '../index/defaultExtractors';
import { NDJSONOperationalSink } from '../operationalSink';
import { resetResolverCounters } from '../producers/resolverProducer';
import { computeHealingAnalytics } from '../analytics/healingAnalytics';
import { computeResolverAnalytics } from '../analytics/resolverAnalytics';
import { computeLocatorHealth } from '../analytics/locatorHealthAnalytics';
import { loadAnalyticsIndex, currentResolverKpi } from '../analytics/analyticsService';
import { resolveLimit, DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT } from '../analytics/analyticsShared';
import type { ResolverProducerKpi } from '../analytics/analyticsTypes';
import type { OperationalEnvelope, OperationalProducer } from '../types/operationalEnvelope';

const T0 = Date.UTC(2026, 6, 16, 10, 0, 0);

/** Real envelopes through the real factory — a hand-rolled literal would not carry a UUID v7. */
function makeEvent(over: Partial<OperationalEnvelope> = {}): OperationalEnvelope {
  return makeOperationalEnvelope({
    producer:        (over.producer ?? 'healing') as OperationalProducer,
    producerVersion: 1,
    locatorId:       over.locatorId ?? 'loc-1',
    operationId:     over.operationId !== undefined ? over.operationId : 'run-1',
    stepId:          over.stepId      !== undefined ? over.stepId      : 'step-1',
    pageKey:         over.pageKey     !== undefined ? over.pageKey     : '/checkout',
    occurredAt:      over.occurredAt ?? T0,
    payload:         over.payload    ?? { tier: 'T2' },
  });
}

const heal = (over: Partial<OperationalEnvelope> = {}): OperationalEnvelope =>
  makeEvent({ producer: 'healing', payload: { tier: 'T2' }, ...over });

const resolve = (over: Partial<OperationalEnvelope> = {}): OperationalEnvelope =>
  makeEvent({ producer: 'resolver', payload: { decision: 'RESOLVED', winnerSource: 'css' }, ...over });

const widget = (over: Partial<OperationalEnvelope> = {}): OperationalEnvelope =>
  makeEvent({ producer: 'widget', operationId: null, stepId: null, payload: { framework: 'Angular' }, ...over });

/** A fixed KPI: computeResolverAnalytics takes it injected, so tests pin it rather than run a resolver. */
const KPI: ResolverProducerKpi = { skipCount: 3, emitCount: 7, skipRate: 0.3, processLocal: true };

beforeEach(() => {
  registerDefaultExtractors();
  resetResolverCounters();
});

// ── OA-1xx: healing aggregation ───────────────────────────────────────────────

describe('OA-1xx healing aggregation', () => {
  it('OA-101: empty input returns the full zero shape, not a crash or a null', () => {
    expect(computeHealingAnalytics([])).toEqual({
      totalEvents: 0, distinctLocators: 0, byTier: {}, topLocators: [], earliestMs: null, latestMs: null,
    });
  });

  it('OA-102: byTier counts through the producer extractor, never a payload read', () => {
    const got = computeHealingAnalytics([
      heal({ payload: { tier: 'T1' } }),
      heal({ payload: { tier: 'T2' } }),
      heal({ payload: { tier: 'T2' } }),
      heal({ payload: { tier: 'T4' } }),
    ]);
    expect(got.byTier).toEqual({ T1: 1, T2: 2, T4: 1 });
    expect(got.totalEvents).toBe(4);
  });

  it('OA-103: a healing event with no tier buckets as `unknown` — it is never dropped', () => {
    // The tier is producer-declared, so a missing one is a fact about the producer
    // worth surfacing. Dropping it would make totals disagree with the stream.
    const got = computeHealingAnalytics([heal({ payload: {} }), heal({ payload: { tier: 'T3' } })]);
    expect(got.byTier).toEqual({ unknown: 1, T3: 1 });
    expect(got.totalEvents).toBe(2);
  });

  it('OA-104: distinctLocators counts elements, not events', () => {
    const got = computeHealingAnalytics([
      heal({ locatorId: 'loc-a' }), heal({ locatorId: 'loc-a' }), heal({ locatorId: 'loc-b' }),
    ]);
    expect([got.totalEvents, got.distinctLocators]).toEqual([3, 2]);
  });

  it('OA-105: topLocators rank descending by event volume', () => {
    const got = computeHealingAnalytics([
      heal({ locatorId: 'loc-cold' }),
      heal({ locatorId: 'loc-hot' }), heal({ locatorId: 'loc-hot' }), heal({ locatorId: 'loc-hot' }),
      heal({ locatorId: 'loc-warm' }), heal({ locatorId: 'loc-warm' }),
    ]);
    expect(got.topLocators).toEqual([
      { locatorId: 'loc-hot',  events: 3 },
      { locatorId: 'loc-warm', events: 2 },
      { locatorId: 'loc-cold', events: 1 },
    ]);
  });

  it('OA-106: equal counts tie-break on locatorId — input order must not change a ranking', () => {
    const forward  = computeHealingAnalytics([heal({ locatorId: 'loc-b' }), heal({ locatorId: 'loc-a' })]);
    const backward = computeHealingAnalytics([heal({ locatorId: 'loc-a' }), heal({ locatorId: 'loc-b' })]);
    expect(forward.topLocators.map(t => t.locatorId)).toEqual(['loc-a', 'loc-b']);
    expect(backward.topLocators.map(t => t.locatorId)).toEqual(['loc-a', 'loc-b']);
  });

  it('OA-107: limit slices topLocators but leaves the totals alone', () => {
    const events = ['a', 'b', 'c', 'd'].map(id => heal({ locatorId: `loc-${id}` }));
    const got    = computeHealingAnalytics(events, { limit: 2 });
    expect(got.topLocators).toHaveLength(2);
    expect([got.totalEvents, got.distinctLocators]).toEqual([4, 4]);
  });

  it('OA-108: earliestMs/latestMs span the events, whatever order they arrive in', () => {
    const got = computeHealingAnalytics([
      heal({ occurredAt: T0 + 5_000 }), heal({ occurredAt: T0 }), heal({ occurredAt: T0 + 2_000 }),
    ]);
    expect([got.earliestMs, got.latestMs]).toEqual([T0, T0 + 5_000]);
  });

  it('OA-109: non-healing events handed in are ignored — the filter is not the caller\'s job', () => {
    const got = computeHealingAnalytics([heal(), resolve({ locatorId: 'loc-r' }), widget({ locatorId: 'loc-w' })]);
    expect([got.totalEvents, got.distinctLocators]).toEqual([1, 1]);
    expect(got.byTier).toEqual({ T2: 1 });
  });
});

// ── OA-2xx: resolver aggregation ──────────────────────────────────────────────

describe('OA-2xx resolver aggregation', () => {
  it('OA-201: byDecision and byWinnerSource come through the resolver extractor', () => {
    const got = computeResolverAnalytics([
      resolve({ payload: { decision: 'RESOLVED',      winnerSource: 'css' } }),
      resolve({ payload: { decision: 'RESOLVED',      winnerSource: 'aria' } }),
      resolve({ payload: { decision: 'NEEDS_HEALING', winnerSource: 'css' } }),
    ], KPI);
    expect(got.byDecision).toEqual({ RESOLVED: 2, NEEDS_HEALING: 1 });
    expect(got.byWinnerSource).toEqual({ css: 2, aria: 1 });
  });

  it('OA-202: absent decision/winnerSource bucket as `unknown`, same reasoning as healing tiers', () => {
    const got = computeResolverAnalytics([resolve({ payload: {} }), resolve({ payload: { decision: 'RESOLVED' } })], KPI);
    expect(got.byDecision).toEqual({ unknown: 1, RESOLVED: 1 });
    expect(got.byWinnerSource).toEqual({ unknown: 2 });
  });

  it('OA-203: the injected KPI is echoed intact, processLocal and all', () => {
    // processLocal must survive to the wire: these counters are process-local, and
    // a dashboard must never present them as historical stream facts.
    const got = computeResolverAnalytics([resolve()], KPI);
    expect(got.producerKpi).toEqual({ skipCount: 3, emitCount: 7, skipRate: 0.3, processLocal: true });
  });

  it('OA-204: PURE — the same input twice yields deep-equal output', () => {
    // Guards the injection decision: were the KPI read from the producer module
    // instead, unrelated run history could move this result between two calls.
    const events = [resolve({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-b' })];
    expect(computeResolverAnalytics(events, KPI)).toEqual(computeResolverAnalytics(events, KPI));
  });

  it('OA-205: non-resolver events handed in are ignored', () => {
    const got = computeResolverAnalytics([resolve(), heal({ locatorId: 'loc-h' }), widget({ locatorId: 'loc-w' })], KPI);
    expect([got.totalEvents, got.distinctLocators]).toEqual([1, 1]);
    expect(got.byDecision).toEqual({ RESOLVED: 1 });
  });

  it('OA-206: topLocators rank and tie-break exactly as healing does', () => {
    const got = computeResolverAnalytics([
      resolve({ locatorId: 'loc-b' }), resolve({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-a' }),
    ], KPI);
    expect(got.topLocators).toEqual([{ locatorId: 'loc-a', events: 2 }, { locatorId: 'loc-b', events: 1 }]);
  });
});

// ── OA-3xx: cross-producer locator health ─────────────────────────────────────

describe('OA-3xx locator health — what the Correlation Law is FOR', () => {
  it('OA-301: one locatorId groups every producer into a single row', () => {
    const got = computeLocatorHealth([
      heal({ locatorId: 'loc-x' }), resolve({ locatorId: 'loc-x' }), widget({ locatorId: 'loc-x' }),
    ]);
    expect(got.rows).toHaveLength(1);
    expect(got.rows[0].totalEvents).toBe(3);
    expect(got.rows[0].byProducer).toEqual({ healing: 1, resolver: 1, widget: 1 });
  });

  it('OA-302: byProducer always carries all three keys, zero-filled', () => {
    // A missing key and a zero mean different things to a dashboard: "we don't
    // know" versus "we know it is none". Only the second is true here.
    const got = computeLocatorHealth([heal({ locatorId: 'loc-solo' })]);
    expect(got.rows[0].byProducer).toEqual({ healing: 1, resolver: 0, widget: 0 });
  });

  it('OA-303: producers lists only the producers that spoke, in healing/resolver/widget order', () => {
    const got = computeLocatorHealth([
      widget({ locatorId: 'loc-x' }), heal({ locatorId: 'loc-x' }), // widget inserted FIRST
    ]);
    expect(got.rows[0].producers).toEqual(['healing', 'widget']); // stable order, not discovery order
  });

  it('OA-304: firstSeenMs/lastSeenMs span the row, whatever order the events arrive in', () => {
    const got = computeLocatorHealth([
      resolve({ locatorId: 'loc-x', occurredAt: T0 + 9_000 }),
      heal({ locatorId: 'loc-x', occurredAt: T0 }),
      widget({ locatorId: 'loc-x', occurredAt: T0 + 4_000 }),
    ]);
    expect([got.rows[0].firstSeenMs, got.rows[0].lastSeenMs]).toEqual([T0, T0 + 9_000]);
  });

  it('OA-305: multiProducerLocators counts ALL locators, not just the rows returned', () => {
    // A limit is a display concern. A total that shrinks when a caller asks for
    // fewer rows is not a total.
    const got = computeLocatorHealth([
      heal({ locatorId: 'loc-x' }), resolve({ locatorId: 'loc-x' }),
      heal({ locatorId: 'loc-y' }), resolve({ locatorId: 'loc-y' }),
      heal({ locatorId: 'loc-z' }),
    ], { limit: 1 });
    expect(got.rows).toHaveLength(1);           // display truncated
    expect(got.multiProducerLocators).toBe(2);  // truth untouched
  });

  it('OA-306: distinctLocators is unaffected by limit', () => {
    const events = ['a', 'b', 'c', 'd', 'e'].map(id => heal({ locatorId: `loc-${id}` }));
    expect(computeLocatorHealth(events, { limit: 2 }).distinctLocators).toBe(5);
  });

  it('OA-307: single-producer locators are grouped too — health is not only the joinable set', () => {
    const got = computeLocatorHealth([heal({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-b' })]);
    expect(got.distinctLocators).toBe(2);
    expect(got.multiProducerLocators).toBe(0);
  });
});

// ── OA-4xx: the service boundary ──────────────────────────────────────────────

describe('OA-4xx analyticsService — the one impure boundary', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-analytics-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  it('OA-401: a NON-EXISTENT stream dir yields an empty index and a zeroed source, never a throw', () => {
    // Empty until data: a platform that has not run yet must answer, not fail.
    const { index, source } = loadAnalyticsIndex(path.join(baseDir, 'does-not-exist'));
    expect(index.size).toBe(0);
    expect(source).toEqual({
      filesRead: 0, malformedLines: 0, invalidRecords: 0, duplicatesDropped: 0, totalEventsIndexed: 0,
    });
    expect(computeHealingAnalytics(index.byProducer('healing')).totalEvents).toBe(0);
  });

  it('OA-402: real NDJSON in the sink\'s own layout loads, indexes, and populates source', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(heal({ locatorId: 'loc-e2e', occurredAt: T0, payload: { tier: 'T2' } }));
    void sink.emit(resolve({ locatorId: 'loc-e2e', occurredAt: T0 + 1 }));

    const { index, source } = loadAnalyticsIndex(baseDir);
    expect(source.filesRead).toBe(2);            // one partition per producer
    expect(source.totalEventsIndexed).toBe(2);
    expect(source.malformedLines).toBe(0);
    expect(source.invalidRecords).toBe(0);

    // Extractors resolve because loadAnalyticsIndex registers them explicitly.
    expect(computeHealingAnalytics(index.byProducer('healing')).byTier).toEqual({ T2: 1 });
    expect(computeResolverAnalytics(index.byProducer('resolver'), KPI).byDecision).toEqual({ RESOLVED: 1 });
    expect(computeLocatorHealth(index.all()).multiProducerLocators).toBe(1);
  });

  it('OA-403: a malformed line is counted in source and never denies the good lines', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(heal({ locatorId: 'loc-good', occurredAt: T0 }));
    fs.appendFileSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'), '{"truncated":\n', 'utf8');

    const { source } = loadAnalyticsIndex(baseDir);
    // This is exactly what `source` exists for: without it, a caller cannot tell
    // "no data" from "data failed to parse" — and only one of those is an incident.
    expect(source.malformedLines).toBe(1);
    expect(source.totalEventsIndexed).toBe(1);
  });

  it('OA-404: currentResolverKpi() reports the process-local counters, flagged as such', () => {
    expect(currentResolverKpi()).toEqual({ skipCount: 0, emitCount: 0, skipRate: 0, processLocal: true });
  });

  it('OA-405: a range passed through LoadOptions filters on read — half-open [from, to)', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(heal({ locatorId: 'loc-early', occurredAt: T0 }));
    void sink.emit(heal({ locatorId: 'loc-late',  occurredAt: T0 + 5_000 }));

    const { index } = loadAnalyticsIndex(baseDir, { range: { fromMs: T0, toMs: T0 + 5_000 } });
    expect(computeHealingAnalytics(index.byProducer('healing')).topLocators)
      .toEqual([{ locatorId: 'loc-early', events: 1 }]); // toMs is exclusive
  });
});

// ── OA-5xx: laws ──────────────────────────────────────────────────────────────

describe('OA-5xx laws — purity, read-only, rebuildability', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-analytics-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  it('OA-501: computing mutates NOTHING in the input events', () => {
    const events   = [heal({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-a' }), widget({ locatorId: 'loc-b' })];
    const snapshot = JSON.parse(JSON.stringify(events));

    computeHealingAnalytics(events);
    computeResolverAnalytics(events, KPI);
    computeLocatorHealth(events);

    expect(events).toEqual(snapshot);
  });

  it('OA-502: computing twice off one index yields deep-equal results', () => {
    const idx = buildOperationalIndex([heal({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-a' })]);
    expect(computeHealingAnalytics(idx.byProducer('healing'))).toEqual(computeHealingAnalytics(idx.byProducer('healing')));
    expect(computeLocatorHealth(idx.all())).toEqual(computeLocatorHealth(idx.all()));
  });

  it('OA-503: READ-ONLY — loading and aggregating writes nothing to the stream files', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(heal({ locatorId: 'loc-ro', occurredAt: T0 }));
    const file   = path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson');
    const before = fs.readFileSync(file, 'utf8');

    const { index } = loadAnalyticsIndex(baseDir);
    computeHealingAnalytics(index.byProducer('healing'));
    computeLocatorHealth(index.all());

    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('OA-504: REBUILDABLE — two loads off the same streams aggregate identically', () => {
    // The Derived Artifact Law: the index is a view, so throwing it away and
    // rebuilding must cost nothing.
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(heal({ locatorId: 'loc-r', occurredAt: T0 }));
    void sink.emit(resolve({ locatorId: 'loc-r', occurredAt: T0 + 1 }));

    const first  = loadAnalyticsIndex(baseDir);
    const second = loadAnalyticsIndex(baseDir);

    expect(second.source).toEqual(first.source);
    expect(computeLocatorHealth(second.index.all())).toEqual(computeLocatorHealth(first.index.all()));
  });
});

// ── OA-6xx: the empty-state contract ──────────────────────────────────────────

describe('OA-6xx empty-state contract — a zero is an answer, not a failure', () => {
  it('OA-601: healing on [] returns the documented empty shape', () => {
    expect(computeHealingAnalytics([])).toEqual({
      totalEvents: 0, distinctLocators: 0, byTier: {}, topLocators: [], earliestMs: null, latestMs: null,
    });
  });

  it('OA-602: resolver on [] returns the documented empty shape, KPI still echoed', () => {
    expect(computeResolverAnalytics([], KPI)).toEqual({
      totalEvents: 0, distinctLocators: 0, byDecision: {}, byWinnerSource: {},
      topLocators: [], earliestMs: null, latestMs: null, producerKpi: KPI,
    });
  });

  it('OA-603: locator health on [] returns the documented empty shape', () => {
    expect(computeLocatorHealth([])).toEqual({ distinctLocators: 0, multiProducerLocators: 0, rows: [] });
  });

  it('OA-604: the only nulls in an empty result are earliestMs/latestMs — never a null collection', () => {
    const h = computeHealingAnalytics([]);
    const r = computeResolverAnalytics([], KPI);
    const l = computeLocatorHealth([]);
    expect([h.byTier, h.topLocators, r.byDecision, r.byWinnerSource, r.topLocators, l.rows])
      .toEqual([{}, [], {}, {}, [], []]);
    expect([h.earliestMs, h.latestMs, r.earliestMs, r.latestMs]).toEqual([null, null, null, null]);
  });
});

describe('OA-7xx shared limit contract', () => {
  // The compute functions clamp their own limit rather than trusting the route to
  // have done it. A negative limit reaching slice(0, n) means "drop the last row"
  // — a silently wrong answer. These pin that it cannot happen from any caller.
  it('OA-701 resolveLimit falls back to the default for absent/NaN/non-numeric', () => {
    expect([
      resolveLimit(undefined),
      resolveLimit(Number.NaN),
      resolveLimit(Number.POSITIVE_INFINITY),
    ]).toEqual([DEFAULT_LIMIT, DEFAULT_LIMIT, DEFAULT_LIMIT]);
  });

  it('OA-702 resolveLimit clamps to [MIN_LIMIT, MAX_LIMIT] and truncates fractions', () => {
    expect([
      resolveLimit(-5),
      resolveLimit(0),
      resolveLimit(5.9),
      resolveLimit(MAX_LIMIT + 1000),
    ]).toEqual([MIN_LIMIT, MIN_LIMIT, 5, MAX_LIMIT]);
  });

  it('OA-703 a negative limit never silently drops a row from any view', () => {
    // Three locators, distinct counts so the ranking is unambiguous.
    const events = [
      heal({ locatorId: 'loc-a' }), heal({ locatorId: 'loc-a' }), heal({ locatorId: 'loc-a' }),
      heal({ locatorId: 'loc-b' }), heal({ locatorId: 'loc-b' }),
      heal({ locatorId: 'loc-c' }),
    ];

    // slice(0, -1) would yield the top TWO here. The clamp makes it the top one.
    expect(computeHealingAnalytics(events, { limit: -1 }).topLocators)
      .toEqual([{ locatorId: 'loc-a', events: 3 }]);
    expect(computeLocatorHealth(events, { limit: -1 }).rows.map(r => r.locatorId))
      .toEqual(['loc-a']);

    const resolverEvents = [resolve({ locatorId: 'loc-a' }), resolve({ locatorId: 'loc-b' })];
    expect(computeResolverAnalytics(resolverEvents, KPI, { limit: -1 }).topLocators)
      .toHaveLength(1);
  });

  it('OA-704 a clamped limit never changes a reported total', () => {
    const events = [
      heal({ locatorId: 'loc-a' }),
      resolve({ locatorId: 'loc-a' }),
      heal({ locatorId: 'loc-b' }),
      resolve({ locatorId: 'loc-c' }),
    ];
    const l = computeLocatorHealth(events, { limit: -1 });

    // One row displayed, but the totals still describe the whole stream.
    expect(l.rows).toHaveLength(1);
    expect(l.distinctLocators).toBe(3);
    expect(l.multiProducerLocators).toBe(1);
    expect(computeHealingAnalytics(events, { limit: -1 }).totalEvents).toBe(2);
  });
});
