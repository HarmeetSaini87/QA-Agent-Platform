/**
 * operationalIndex.test.ts — Operational Platform (WP-O6)
 *
 * Qualification for the Operational Index — PR-3 §8b's reserved layer.
 *
 * DERIVED ARTIFACT LAW (frozen 2026-07-16): the index is always rebuildable from
 * the NDJSON streams alone and is never the source of truth. OI-8xx enforces it.
 *
 *   OI-1xx  single-stream indexing
 *   OI-2xx  cross-stream correlation (the Correlation Law's payoff)
 *   OI-3xx  duplicate event rejection
 *   OI-4xx  unknown payload preservation (Payload Authority Law)
 *   OI-5xx  out-of-order occurredAt
 *   OI-6xx  missing optional fields
 *   OI-7xx  large dataset
 *   OI-8xx  read-only guarantee + rebuildability
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import { buildOperationalIndex } from '../index/indexBuilder';
import { registerIndexExtractor, resetIndexExtractors, getIndexExtractor } from '../index/operationalIndex';
import { registerDefaultExtractors } from '../index/defaultExtractors';
import { loadOperationalEvents, availableProducers } from '../index/indexStore';
import {
  findByLocator, findByOperation, findByProducer, findByTimeRange, findByPage,
  findByStep, findBySecondary, findHealingTimeline, correlateByLocator,
  findMultiProducerLocators, findByEventId,
} from '../index/query';
import { NDJSONOperationalSink } from '../operationalSink';
import { makeOperationalEnvelope } from '../operationalEnvelopeFactory';
import type { OperationalEnvelope, OperationalProducer } from '../types/operationalEnvelope';

const T0 = Date.UTC(2026, 6, 16, 10, 0, 0);

function env(over: Partial<OperationalEnvelope> = {}): OperationalEnvelope {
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

beforeEach(() => resetIndexExtractors());
afterEach(()  => vi.restoreAllMocks());

// ── OI-1xx: single stream ─────────────────────────────────────────────────────

describe('OI-1xx single-stream indexing', () => {
  it('OI-101: indexes by locatorId — the correlation spine', () => {
    const idx = buildOperationalIndex([env({ locatorId: 'loc-a' }), env({ locatorId: 'loc-b' })]);
    expect(findByLocator(idx, 'loc-a')).toHaveLength(1);
    expect(findByLocator(idx, 'loc-b')).toHaveLength(1);
  });

  it('OI-102: indexes by operationId, producer, pageKey, stepId and eventId', () => {
    const e   = env();
    const idx = buildOperationalIndex([e]);
    expect(findByOperation(idx, 'run-1')).toHaveLength(1);
    expect(findByProducer(idx, 'healing')).toHaveLength(1);
    expect(findByPage(idx, '/checkout')).toHaveLength(1);
    expect(findByStep(idx, 'step-1')).toHaveLength(1);
    expect(findByEventId(idx, e.eventId)).toBe(e);
  });

  it('OI-103: an unknown key returns empty, never undefined or a throw', () => {
    const idx = buildOperationalIndex([env()]);
    expect(findByLocator(idx, 'nope')).toEqual([]);
    expect(findByOperation(idx, 'nope')).toEqual([]);
    expect(findByEventId(idx, 'nope')).toBeUndefined();
  });

  it('OI-104: an empty input builds a valid empty index, not a crash', () => {
    const idx = buildOperationalIndex([]);
    expect(idx.size).toBe(0);
    expect(idx.stats.earliestMs).toBeNull();
    expect(idx.stats.latestMs).toBeNull();
  });

  it('OI-105: invalid envelopes are dropped and counted', () => {
    const bad = { ...env(), locatorId: '' } as OperationalEnvelope; // breaks Correlation Law
    const idx = buildOperationalIndex([env(), bad]);
    expect(idx.size).toBe(1);
    expect(idx.stats.invalidDropped).toBe(1);
  });

  it('OI-106: stats report per-producer counts and the time span', () => {
    const idx = buildOperationalIndex([
      env({ producer: 'healing',  occurredAt: T0 }),
      env({ producer: 'resolver', occurredAt: T0 + 5_000, payload: { decision: 'RESOLVED' } }),
    ]);
    expect(idx.stats.byProducer).toEqual({ healing: 1, resolver: 1, widget: 0 });
    expect([idx.stats.earliestMs, idx.stats.latestMs]).toEqual([T0, T0 + 5_000]);
  });
});

// ── OI-2xx: cross-stream correlation ──────────────────────────────────────────

describe('OI-2xx cross-stream correlation — what the Correlation Law is FOR', () => {
  const three = () => [
    env({ producer: 'healing',  locatorId: 'loc-x', occurredAt: T0 + 2_000 }),
    env({ producer: 'resolver', locatorId: 'loc-x', occurredAt: T0 + 1_000, payload: { decision: 'NEEDS_HEALING' } }),
    env({ producer: 'widget',   locatorId: 'loc-x', occurredAt: T0,         operationId: null, stepId: null, payload: { framework: 'Angular' } }),
  ];

  it('OI-201: one locatorId joins all three producers', () => {
    expect(findByLocator(buildOperationalIndex(three()), 'loc-x')).toHaveLength(3);
  });

  it('OI-202: the joined view is chronological across streams, not grouped by producer', () => {
    const got = findByLocator(buildOperationalIndex(three()), 'loc-x').map(e => e.producer);
    expect(got).toEqual(['widget', 'resolver', 'healing']); // T0, +1s, +2s
  });

  it('OI-203: correlateByLocator splits one element story per producer', () => {
    const c = correlateByLocator(buildOperationalIndex(three()), 'loc-x');
    expect([c.healing.length, c.resolver.length, c.widget.length]).toEqual([1, 1, 1]);
  });

  it('OI-204: correlateByLocator returns empty arrays for absent producers, not undefined', () => {
    const c = correlateByLocator(buildOperationalIndex([env({ locatorId: 'solo' })]), 'solo');
    expect(c.resolver).toEqual([]);
    expect(c.widget).toEqual([]);
  });

  it('OI-205: findMultiProducerLocators identifies the joinable set only', () => {
    const idx = buildOperationalIndex([
      ...three(),
      env({ producer: 'healing', locatorId: 'loc-lonely' }),
    ]);
    expect(findMultiProducerLocators(idx)).toEqual(['loc-x']);
  });

  it('OI-206: operationId correlates one run across producers', () => {
    const idx = buildOperationalIndex([
      env({ producer: 'healing',  operationId: 'run-9', locatorId: 'l1' }),
      env({ producer: 'resolver', operationId: 'run-9', locatorId: 'l2', payload: { decision: 'RESOLVED' } }),
      env({ producer: 'healing',  operationId: 'run-8', locatorId: 'l3' }),
    ]);
    expect(findByOperation(idx, 'run-9')).toHaveLength(2);
  });

  it('OI-207: findHealingTimeline filters on the ENVELOPE producer, not the payload', () => {
    // Stays correct however HealEvent evolves — no payload interpretation.
    const t = findHealingTimeline(buildOperationalIndex(three()), 'loc-x');
    expect(t).toHaveLength(1);
    expect(t[0].producer).toBe('healing');
  });
});

// ── OI-3xx: duplicate rejection ───────────────────────────────────────────────

describe('OI-3xx duplicate event rejection', () => {
  it('OI-301: the same eventId twice is indexed once', () => {
    const e   = env();
    const idx = buildOperationalIndex([e, e]);
    expect(idx.size).toBe(1);
    expect(idx.stats.duplicatesDropped).toBe(1);
  });

  it('OI-302: a duplicate does not double-count in a locator bucket', () => {
    const e = env({ locatorId: 'loc-dup' });
    expect(findByLocator(buildOperationalIndex([e, e, e]), 'loc-dup')).toHaveLength(1);
  });

  it('OI-303: distinct events sharing every field EXCEPT eventId are both kept', () => {
    // Two real occurrences can be identical in content — eventId is what makes
    // them distinct occurrences (OQ-1). Only eventId decides duplication.
    const a = env({ locatorId: 'loc-same' });
    const b = env({ locatorId: 'loc-same' });
    expect(a.eventId).not.toBe(b.eventId);
    expect(buildOperationalIndex([a, b]).size).toBe(2);
  });

  it('OI-304: re-ingesting a whole stream is idempotent — rebuild is safe', () => {
    const batch = [env({ locatorId: 'l1' }), env({ locatorId: 'l2' })];
    const once  = buildOperationalIndex(batch);
    const twice = buildOperationalIndex([...batch, ...batch]);
    expect(twice.size).toBe(once.size);
    expect(twice.stats.duplicatesDropped).toBe(2);
  });
});

// ── OI-4xx: unknown payload preservation ──────────────────────────────────────

describe('OI-4xx unknown payload preservation (Payload Authority Law)', () => {
  it('OI-401: payloads are held by reference — never copied, filtered or rewritten', () => {
    const payload = { tier: 'T2', futureField: { deep: [1, 2] } };
    const e       = env({ payload });
    expect(buildOperationalIndex([e]).byEventId(e.eventId)!.payload).toBe(payload);
  });

  it('OI-402: an unrecognised payload shape indexes fine — the index needs only the envelope', () => {
    const e = env({ payload: { totallyUnknown: true, nested: { x: 1 } } });
    expect(findByLocator(buildOperationalIndex([e]), 'loc-1')).toHaveLength(1);
  });

  it('OI-403: building does not mutate the input events', () => {
    const e    = env();
    const copy = JSON.parse(JSON.stringify(e));
    buildOperationalIndex([e]);
    expect(e).toEqual(copy);
  });

  it('OI-404: with NO extractor registered, payload fields are simply not indexed — no crash', () => {
    const idx = buildOperationalIndex([env({ payload: { tier: 'T2' } })]);
    expect(findBySecondary(idx, 'tier', 'T2')).toEqual([]);
  });

  it('OI-405: a registered extractor supplies secondary keys without the index knowing the schema', () => {
    registerIndexExtractor('healing', (p: any) => ({ tier: p?.tier ?? null }));
    const idx = buildOperationalIndex([
      env({ payload: { tier: 'T2' } }),
      env({ payload: { tier: 'T4' }, locatorId: 'loc-2' }),
    ]);
    expect(findBySecondary(idx, 'tier', 'T2')).toHaveLength(1);
    expect(findBySecondary(idx, 'tier', 'T4')).toHaveLength(1);
  });

  it('OI-406: extractors are per-producer — resolver decisions and healing tiers coexist', () => {
    registerIndexExtractor('healing',  (p: any) => ({ tier: p?.tier ?? null }));
    registerIndexExtractor('resolver', (p: any) => ({ decision: p?.decision ?? null }));
    const idx = buildOperationalIndex([
      env({ producer: 'healing',  payload: { tier: 'T2' } }),
      env({ producer: 'resolver', payload: { decision: 'RESOLVED' } }),
    ]);
    expect(findBySecondary(idx, 'tier', 'T2')).toHaveLength(1);
    expect(findBySecondary(idx, 'decision', 'RESOLVED')).toHaveLength(1);
  });

  it('OI-407: a THROWING extractor degrades to no secondary keys — it never fails the build', () => {
    // One misbehaving producer must not deny the platform its correlation spine.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    registerIndexExtractor('healing', () => { throw new Error('bad extractor'); });
    const idx = buildOperationalIndex([env()]);
    expect(idx.size).toBe(1);
    expect(findByLocator(idx, 'loc-1')).toHaveLength(1);
  });

  it('OI-408: a null extracted value is not indexed — no bucket for an absent field', () => {
    registerIndexExtractor('healing', (p: any) => ({ tier: p?.tier ?? null }));
    const idx = buildOperationalIndex([env({ payload: { noTierHere: true } })]);
    expect(findBySecondary(idx, 'tier', 'null')).toEqual([]);
    expect(idx.size).toBe(1);
  });
});

// ── OI-5xx: out-of-order occurredAt ───────────────────────────────────────────

describe('OI-5xx out-of-order occurredAt', () => {
  const scrambled = () => [
    env({ locatorId: 'l', occurredAt: T0 + 3_000, payload: { n: 3 } }),
    env({ locatorId: 'l', occurredAt: T0,         payload: { n: 1 } }),
    env({ locatorId: 'l', occurredAt: T0 + 6_000, payload: { n: 4 } }),
    env({ locatorId: 'l', occurredAt: T0 + 1_000, payload: { n: 2 } }),
  ];

  it('OI-501: input arriving unsorted is indexed chronologically', () => {
    // Streams are per-producer and per-day, so a cross-stream read is ALWAYS
    // interleaved. Sorting is the index's job, not the caller's.
    expect(buildOperationalIndex(scrambled()).all().map(e => (e.payload as any).n)).toEqual([1, 2, 3, 4]);
  });

  it('OI-502: locator buckets are chronological too, not insertion-ordered', () => {
    expect(findByLocator(buildOperationalIndex(scrambled()), 'l').map(e => (e.payload as any).n))
      .toEqual([1, 2, 3, 4]);
  });

  it('OI-503: identical occurredAt ties break on eventId — deterministic, not arbitrary', () => {
    const a = env({ occurredAt: T0 });
    const b = env({ occurredAt: T0 });
    const forward  = buildOperationalIndex([a, b]).all().map(e => e.eventId);
    const backward = buildOperationalIndex([b, a]).all().map(e => e.eventId);
    expect(forward).toEqual(backward); // read order must not change the build
  });

  it('OI-504: findByTimeRange is half-open [from, to) so adjacent windows tile', () => {
    const idx = buildOperationalIndex(scrambled());
    expect(findByTimeRange(idx, { fromMs: T0, toMs: T0 + 3_000 }).map(e => (e.payload as any).n)).toEqual([1, 2]);
    expect(findByTimeRange(idx, { fromMs: T0 + 3_000, toMs: T0 + 9_000 }).map(e => (e.payload as any).n)).toEqual([3, 4]);
  });

  it('OI-505: a range matching nothing returns empty', () => {
    expect(findByTimeRange(buildOperationalIndex(scrambled()), { fromMs: 1, toMs: 2 })).toEqual([]);
  });
});

// ── OI-6xx: missing optional fields ───────────────────────────────────────────

describe('OI-6xx missing optional fields', () => {
  it('OI-601: a record-time event (operationId/stepId null) still indexes by locator', () => {
    const idx = buildOperationalIndex([
      env({ producer: 'widget', operationId: null, stepId: null, pageKey: null, payload: { framework: 'React' } }),
    ]);
    expect(findByLocator(idx, 'loc-1')).toHaveLength(1);
  });

  it('OI-602: null optionals create no bucket — a null is not a key', () => {
    const idx = buildOperationalIndex([env({ operationId: null, stepId: null, pageKey: null })]);
    expect(findByOperation(idx, 'null')).toEqual([]);
    expect(findByPage(idx, 'null')).toEqual([]);
    expect(findByStep(idx, 'null')).toEqual([]);
  });

  it('OI-603: events with and without optionals coexist under one locator', () => {
    const idx = buildOperationalIndex([
      env({ locatorId: 'mix', operationId: 'run-1', occurredAt: T0 }),
      env({ locatorId: 'mix', operationId: null,    occurredAt: T0 + 1 }),
    ]);
    expect(findByLocator(idx, 'mix')).toHaveLength(2);
    expect(findByOperation(idx, 'run-1')).toHaveLength(1);
  });
});

// ── OI-7xx: large dataset ─────────────────────────────────────────────────────

describe('OI-7xx large dataset', () => {
  it('OI-701: indexes 50k events across 3 producers and answers queries', () => {
    const events: OperationalEnvelope[] = [];
    const producers: OperationalProducer[] = ['healing', 'resolver', 'widget'];
    for (let i = 0; i < 50_000; i++) {
      events.push(env({
        producer:   producers[i % 3],
        locatorId:  `loc-${i % 500}`,
        operationId: `run-${i % 50}`,
        occurredAt: T0 + (i % 1000),
        payload:    { i },
      }));
    }
    const idx = buildOperationalIndex(events);
    expect(idx.size).toBe(50_000);
    expect(findByLocator(idx, 'loc-7')).toHaveLength(100);   // 50000/500
    expect(findByOperation(idx, 'run-7')).toHaveLength(1000); // 50000/50
  });

  it('OI-702: lookups stay chronological at scale', () => {
    const events = Array.from({ length: 5_000 }, (_, i) =>
      env({ locatorId: 'hot', occurredAt: T0 + (5_000 - i) }), // reverse order in
    );
    const got = findByLocator(buildOperationalIndex(events), 'hot').map(e => e.occurredAt);
    expect(got).toEqual([...got].sort((a, b) => a - b));
  });
});

// ── OI-8xx: read-only guarantee + rebuildability ──────────────────────────────

describe('OI-8xx read-only guarantee (Derived Artifact Law)', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-idx-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  it('OI-801: mutating a returned array cannot corrupt the index', () => {
    const idx = buildOperationalIndex([env({ locatorId: 'loc-ro' })]);
    idx.byLocator('loc-ro').push(env({ locatorId: 'loc-ro' })); // caller misbehaves
    expect(findByLocator(idx, 'loc-ro')).toHaveLength(1);       // index unmoved
  });

  it('OI-802: all() hands out a copy, not the internal ordering', () => {
    const idx = buildOperationalIndex([env(), env({ locatorId: 'l2' })]);
    idx.all().length = 0;
    expect(idx.all()).toHaveLength(2);
  });

  it('OI-803: building and querying writes NOTHING to the stream directory', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(env({ locatorId: 'loc-disk' }));
    const before = fs.readFileSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'), 'utf8');

    const idx = buildOperationalIndex(loadOperationalEvents(baseDir).events);
    findByLocator(idx, 'loc-disk');
    findByTimeRange(idx, { fromMs: 0, toMs: Date.now() + 1e9 });

    const after = fs.readFileSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'), 'utf8');
    expect(after).toBe(before);
  });

  it('OI-804: REBUILDABLE — the index reconstructs from the streams alone, identically', () => {
    // The Derived Artifact Law in one test: delete the index, rebuild from
    // NDJSON, lose nothing.
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(env({ producer: 'healing',  locatorId: 'loc-r', occurredAt: T0 }));
    void sink.emit(env({ producer: 'resolver', locatorId: 'loc-r', occurredAt: T0 + 1, payload: { decision: 'RESOLVED' } }));

    const first  = buildOperationalIndex(loadOperationalEvents(baseDir).events);
    const second = buildOperationalIndex(loadOperationalEvents(baseDir).events);

    expect(second.size).toBe(first.size);
    expect(second.all().map(e => e.eventId)).toEqual(first.all().map(e => e.eventId));
    expect(second.stats).toEqual(first.stats);
  });

  it('OI-805: a full round trip — sink -> streams -> load -> index -> correlate', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(env({ producer: 'healing',  locatorId: 'loc-e2e', occurredAt: T0 + 1 }));
    void sink.emit(env({ producer: 'resolver', locatorId: 'loc-e2e', occurredAt: T0, payload: { decision: 'NEEDS_HEALING' } }));

    const loaded = loadOperationalEvents(baseDir);
    expect(loaded.filesRead).toBe(2);
    expect(loaded.malformedLines).toBe(0);

    const c = correlateByLocator(buildOperationalIndex(loaded.events), 'loc-e2e');
    expect(c.resolver).toHaveLength(1);
    expect(c.healing).toHaveLength(1);
  });

  it('OI-806: a malformed trailing line is counted and skipped — one bad line never denies the good ones', () => {
    // Normal for an append-only log whose process exited mid-write.
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(env({ locatorId: 'loc-good' }));
    fs.appendFileSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'), '{"truncated":\n', 'utf8');

    const loaded = loadOperationalEvents(baseDir);
    expect(loaded.malformedLines).toBe(1);
    expect(loaded.events).toHaveLength(1);
  });

  it('OI-807: load filters by producer and by occurredAt range', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(env({ producer: 'healing',  locatorId: 'l1', occurredAt: T0 }));
    void sink.emit(env({ producer: 'resolver', locatorId: 'l2', occurredAt: T0, payload: { decision: 'RESOLVED' } }));

    expect(loadOperationalEvents(baseDir, { producers: ['healing'] }).events).toHaveLength(1);
    expect(loadOperationalEvents(baseDir, { range: { fromMs: 0, toMs: T0 } }).events).toHaveLength(0);
    expect(availableProducers(baseDir).sort()).toEqual(['healing', 'resolver']);
  });

  it('OI-808: loading an absent baseDir yields an empty result, not a throw', () => {
    const loaded = loadOperationalEvents(path.join(baseDir, 'does-not-exist'));
    expect(loaded.events).toEqual([]);
    expect(loaded.filesRead).toBe(0);
  });
});

// ── OI-9xx: default extractors (the registry, actually wired) ──────────────────

describe('OI-9xx default producer extractors', () => {
  it('OI-901: healing declares `tier` from a real HealEvent payload', () => {
    registerDefaultExtractors();
    const idx = buildOperationalIndex([
      env({ producer: 'healing', payload: { stepOrder: 1, keyword: 'click', locatorId: 'loc-1', healed: '#x', healedType: 'css', confidence: 90, tier: 'T2', at: '2026-07-16T10:00:00.000Z' } }),
    ]);
    expect(findBySecondary(idx, 'tier', 'T2')).toHaveLength(1);
  });

  it('OI-902: resolver declares `decision` and `winnerSource` from a real ResolutionEvent payload', () => {
    registerDefaultExtractors();
    const idx = buildOperationalIndex([
      env({ producer: 'resolver', payload: { decision: 'RESOLVED', winnerSource: 'css', stepId: 'step-1' } }),
    ]);
    expect(findBySecondary(idx, 'decision', 'RESOLVED')).toHaveLength(1);
    expect(findBySecondary(idx, 'winnerSource', 'css')).toHaveLength(1);
  });

  it('OI-903: extractors tolerate a payload missing their field — null, not a throw', () => {
    registerDefaultExtractors();
    const idx = buildOperationalIndex([
      env({ producer: 'healing',  payload: {} }),
      env({ producer: 'resolver', payload: {}, locatorId: 'loc-2' }),
    ]);
    expect(idx.size).toBe(2);
    expect(findBySecondary(idx, 'tier', 'T2')).toEqual([]);
  });

  it('OI-904: no widget extractor is registered — WP-O5 is deferred, so the key set does not claim it', () => {
    registerDefaultExtractors();
    expect(getIndexExtractor('healing')).toBeDefined();
    expect(getIndexExtractor('resolver')).toBeDefined();
    expect(getIndexExtractor('widget')).toBeUndefined();
  });

  it('OI-905: registration is explicit — an unregistered process indexes envelopes but no secondary keys', () => {
    // resetIndexExtractors() ran in beforeEach and registerDefaultExtractors() is
    // deliberately NOT called here.
    const idx = buildOperationalIndex([env({ producer: 'healing', payload: { tier: 'T2' } })]);
    expect(idx.size).toBe(1);
    expect(findBySecondary(idx, 'tier', 'T2')).toEqual([]);
  });
});
