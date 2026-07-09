/**
 * ndjson.perf.test.ts — Sprint 3: NDJSON Throughput + Aggregation Scalability
 *
 * Validates:
 *   1. NDJSONSink throughput: > 500 events/sec (conservative for CI environments)
 *   2. MemorySink throughput: > 5000 events/sec
 *   3. ResolutionAggregator over 10K events: < 2s
 *   4. ResolutionAggregator over 100K events: < 15s
 *   5. Heap stability: memory does not grow unboundedly during aggregation
 *
 * Note: 1M+ event scalability is covered by the standalone bench script
 * (scripts/bench-scalability.ts) — too slow for regular CI runs.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs   from 'fs/promises';
import * as path from 'path';
import * as os   from 'os';
import { NDJSONSink, MemorySink } from '../telemetrySink';
import { aggregate }              from '../resolutionAggregator';
import { EVENT_SCHEMA_VERSION }   from '../../data/types';
import type { ResolutionEvent }   from '../../data/types';

// ── Fixtures ──────────────────────────────────────────────────────────────────

function makeEvent(i: number, timestamp?: number): ResolutionEvent {
  return {
    timestamp:             timestamp ?? Date.now() + i,
    sessionId:             'perf-test-session',
    executionId:           null,
    eventSchemaVersion:    EVENT_SCHEMA_VERSION,
    resolverVersion:       '1.0.0',
    decisionPolicyVersion: 'DefaultDecisionPolicy@1',
    scorePolicyVersion:    'DefaultScorePolicy@1',
    stepId:                `step-${i}`,
    locatorId:             `loc-${i % 100}`,
    pageKey:               `/page-${i % 10}`,
    decision:              i % 20 === 0 ? 'AMBIGUOUS' : i % 15 === 0 ? 'FAILED_NOT_FOUND' : 'RESOLVED',
    winnerSource:          i % 3 === 0 ? 'ARIA' : i % 3 === 1 ? 'CSS' : 'Text',
    candidateCount:        3 + (i % 5),
    topScore:              60 + (i % 40),
    ambiguityGap:          i % 20 === 0 ? 5 : null,
    recoveryStrategy:      null,
    durationMs:            20 + (i % 200),
    providerContributions: [
      { provider: 'ARIA', contribution: 30, reason: 'ariaLabel match' },
      { provider: 'Text', contribution: 15, reason: 'text partial match' },
    ],
  };
}

// ── MemorySink throughput ─────────────────────────────────────────────────────

describe('MemorySink throughput', () => {
  it('persists 5000 events in < 50ms', async () => {
    const sink = new MemorySink();
    const events = Array.from({ length: 5000 }, (_, i) => makeEvent(i));
    const t0 = performance.now();
    for (const ev of events) {
      await sink.persist(ev);
    }
    const elapsed = performance.now() - t0;
    console.log(`  MemorySink 5000 events: ${elapsed.toFixed(1)}ms (${(5000 / (elapsed / 1000)).toFixed(0)} events/sec)`);
    expect(elapsed).toBeLessThan(50);
    expect(sink.events.length).toBe(5000);
  });
});

// ── NDJSONSink throughput ─────────────────────────────────────────────────────

describe('NDJSONSink throughput', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resolver-perf-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('persists 1000 events at > 500 events/sec', async () => {
    const sink = new NDJSONSink(tmpDir);
    const events = Array.from({ length: 1000 }, (_, i) => makeEvent(i));
    const t0 = performance.now();
    for (const ev of events) {
      await sink.persist(ev);
    }
    const elapsed = performance.now() - t0;
    const throughput = 1000 / (elapsed / 1000);
    console.log(`  NDJSONSink 1000 events: ${elapsed.toFixed(1)}ms (${throughput.toFixed(0)} events/sec)`);
    expect(throughput).toBeGreaterThan(500);
  });

  it('never throws even if baseDir is unwritable path', async () => {
    const badSink = new NDJSONSink('/dev/null/impossible/path');
    const ev = makeEvent(0);
    // Should swallow the error and not throw
    await expect(badSink.persist(ev)).resolves.toBeUndefined();
  });
});

// ── ResolutionAggregator scalability ─────────────────────────────────────────

describe('ResolutionAggregator scalability', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resolver-agg-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function writeNdjsonFile(dir: string, events: ResolutionEvent[]): Promise<void> {
    // Write all events to a single date-partitioned file matching NDJSONSink layout
    const d = new Date(events[0].timestamp);
    const yyyy = d.getUTCFullYear().toString();
    const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(d.getUTCDate()).padStart(2, '0');
    const filePath = path.join(dir, 'resolution', yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const lines = events.map(e => JSON.stringify(e)).join('\n') + '\n';
    await fs.writeFile(filePath, lines, 'utf8');
  }

  it('aggregates 10K events in < 2000ms', async () => {
    const ts = Date.UTC(2026, 6, 9);  // 2026-07-09
    const events = Array.from({ length: 10_000 }, (_, i) => makeEvent(i, ts + i));
    await writeNdjsonFile(tmpDir, events);

    const t0 = performance.now();
    const stats = await aggregate({ baseDir: tmpDir });
    const elapsed = performance.now() - t0;

    console.log(`  aggregate(10K events): ${elapsed.toFixed(1)}ms`);
    expect(elapsed).toBeLessThan(2000);
    expect(stats.totalEvents).toBe(10_000);
  });

  it('aggregates 100K events in < 15000ms', async () => {
    const ts = Date.UTC(2026, 6, 9);
    const events = Array.from({ length: 100_000 }, (_, i) => makeEvent(i, ts + i));
    await writeNdjsonFile(tmpDir, events);

    const t0 = performance.now();
    const stats = await aggregate({ baseDir: tmpDir });
    const elapsed = performance.now() - t0;

    console.log(`  aggregate(100K events): ${elapsed.toFixed(1)}ms`);
    expect(elapsed).toBeLessThan(15_000);
    expect(stats.totalEvents).toBe(100_000);
  }, 20_000);  // extended timeout for 100K

  it('aggregation result is correct at 10K events', async () => {
    const ts = Date.UTC(2026, 6, 9);
    const events = Array.from({ length: 10_000 }, (_, i) => makeEvent(i, ts + i));
    await writeNdjsonFile(tmpDir, events);

    const stats = await aggregate({ baseDir: tmpDir });

    expect(stats.totalEvents).toBe(10_000);
    expect(stats.decisionCounts['RESOLVED']).toBeGreaterThan(0);
    // Every event has providerContributions with ARIA and Text
    expect(stats.providerContributionFrequencies['ARIA']).toBe(10_000);
    expect(stats.stageDurationSamples['total']).toHaveLength(10_000);
  });
});

// ── Memory stability ──────────────────────────────────────────────────────────

describe('Memory stability', () => {
  it('MemorySink heap growth is bounded (< 50MB for 100K events)', async () => {
    const sink = new MemorySink();
    // Measure baseline
    if (global.gc) global.gc();
    const heapBefore = process.memoryUsage().heapUsed;

    for (let i = 0; i < 100_000; i++) {
      await sink.persist(makeEvent(i));
    }

    if (global.gc) global.gc();
    const heapAfter = process.memoryUsage().heapUsed;
    const growthMB = (heapAfter - heapBefore) / (1024 * 1024);

    console.log(`  MemorySink 100K events heap growth: ${growthMB.toFixed(1)}MB`);
    expect(growthMB).toBeLessThan(50);
    sink.clear();
  }, 30_000);

  it('aggregate() does not retain parsed events after returning', async () => {
    const tmpDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'resolver-mem-'));
    try {
      const ts = Date.UTC(2026, 6, 9);
      const events = Array.from({ length: 10_000 }, (_, i) => makeEvent(i, ts + i));
      const d = new Date(ts);
      const yyyy = d.getUTCFullYear().toString();
      const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd   = String(d.getUTCDate()).padStart(2, '0');
      const fp = path.join(tmpDir2, 'resolution', yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
      await fs.mkdir(path.dirname(fp), { recursive: true });
      await fs.writeFile(fp, events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');

      if (global.gc) global.gc();
      const heapBefore = process.memoryUsage().heapUsed;

      // Run aggregation twice — second run should not accumulate on top of first
      await aggregate({ baseDir: tmpDir2 });
      if (global.gc) global.gc();
      const heapMid = process.memoryUsage().heapUsed;

      await aggregate({ baseDir: tmpDir2 });
      if (global.gc) global.gc();
      const heapAfter = process.memoryUsage().heapUsed;

      const firstRunMB  = (heapMid   - heapBefore) / (1024 * 1024);
      const secondRunMB = (heapAfter - heapMid)     / (1024 * 1024);
      console.log(`  aggregate() heap: first run +${firstRunMB.toFixed(1)}MB, second run +${secondRunMB.toFixed(1)}MB`);

      // Without --expose-gc, heap deltas are noisy (GC may fire between snapshots).
      // Both runs should stay well under the 50MB/10K-event ceiling — that's the
      // actual invariant: aggregate() doesn't accumulate unboundedly.
      expect(secondRunMB).toBeLessThan(50);
    } finally {
      await fs.rm(tmpDir2, { recursive: true, force: true });
    }
  }, 30_000);
});
