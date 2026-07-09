/**
 * bench-scalability.ts — Sprint 3: Large-scale aggregation benchmark
 *
 * Run with: npx tsx scripts/bench-scalability.ts
 *
 * Tests ResolutionAggregator at 1M, 5M, and (optionally) 10M events.
 * Too slow for CI — run manually before major releases or after aggregator changes.
 *
 * Outputs a baseline report to stdout. Save it for comparison:
 *   npx tsx scripts/bench-scalability.ts > docs/resolver/perf-baseline.txt
 */

import * as fs   from 'fs/promises';
import * as path from 'path';
import * as os   from 'os';
import { aggregate }            from '../src/utils/resolutionAggregator';
import { computeMetrics }       from '../src/utils/metricsEngine';
import { EVENT_SCHEMA_VERSION } from '../src/data/types';
import type { ResolutionEvent } from '../src/data/types';

// ── Event factory ─────────────────────────────────────────────────────────────

function makeEvent(i: number, timestamp: number): ResolutionEvent {
  return {
    timestamp,
    sessionId:             'bench-session',
    executionId:           null,
    eventSchemaVersion:    EVENT_SCHEMA_VERSION,
    resolverVersion:       '1.0.0',
    decisionPolicyVersion: 'DefaultDecisionPolicy@1',
    scorePolicyVersion:    'DefaultScorePolicy@1',
    stepId:                `step-${i}`,
    locatorId:             `loc-${i % 1000}`,
    pageKey:               `/page-${i % 50}`,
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

// ── NDJSON writer ─────────────────────────────────────────────────────────────
// Writes N events split across daily files matching NDJSONSink's path layout.

async function writeEvents(baseDir: string, n: number, eventsPerFile = 100_000): Promise<void> {
  const baseTs = Date.UTC(2026, 6, 1);  // 2026-07-01 UTC
  let written = 0;

  while (written < n) {
    const batchSize = Math.min(eventsPerFile, n - written);
    const dayOffset = Math.floor(written / eventsPerFile);
    const dayTs = baseTs + dayOffset * 86_400_000;

    const d    = new Date(dayTs);
    const yyyy = d.getUTCFullYear().toString();
    const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(d.getUTCDate()).padStart(2, '0');
    const fp   = path.join(baseDir, 'resolution', yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
    await fs.mkdir(path.dirname(fp), { recursive: true });

    const lines: string[] = [];
    for (let i = 0; i < batchSize; i++) {
      lines.push(JSON.stringify(makeEvent(written + i, dayTs + i)));
    }
    await fs.writeFile(fp, lines.join('\n') + '\n', 'utf8');
    written += batchSize;
    process.stdout.write(`  written ${written.toLocaleString()}/${n.toLocaleString()} events\r`);
  }
  process.stdout.write('\n');
}

// ── Benchmark runner ──────────────────────────────────────────────────────────

interface BenchResult {
  n:              number;
  writeMs:        number;
  aggregateMs:    number;
  metricsMs:      number;
  totalMs:        number;
  throughput:     number;
  heapAfterMB:    number;
}

async function runBenchmark(n: number): Promise<BenchResult> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `bench-${n}-`));
  try {
    // Write phase
    const t0 = performance.now();
    await writeEvents(tmpDir, n);
    const writeMs = performance.now() - t0;

    // Aggregation phase
    const t1 = performance.now();
    const stats = await aggregate({ baseDir: tmpDir });
    const aggregateMs = performance.now() - t1;

    if (stats.totalEvents !== n) {
      throw new Error(`Expected ${n} events, got ${stats.totalEvents}`);
    }

    // Metrics phase
    const t2 = performance.now();
    computeMetrics(stats);
    const metricsMs = performance.now() - t2;

    const heapAfterMB = process.memoryUsage().heapUsed / (1024 * 1024);
    const totalMs = performance.now() - t0;

    return {
      n,
      writeMs:     Math.round(writeMs),
      aggregateMs: Math.round(aggregateMs),
      metricsMs:   Math.round(metricsMs),
      totalMs:     Math.round(totalMs),
      throughput:  Math.round(n / (aggregateMs / 1000)),
      heapAfterMB: Math.round(heapAfterMB),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const scales = [1_000_000, 5_000_000];
  // Uncomment to add 10M (takes ~5–15 min depending on hardware):
  // scales.push(10_000_000);

  console.log('Element Resolution Platform — Scalability Benchmark');
  console.log(`Date: ${new Date().toISOString()}`);
  console.log(`Node: ${process.version}  Platform: ${process.platform}`);
  console.log('─'.repeat(70));

  const results: BenchResult[] = [];

  for (const n of scales) {
    console.log(`\nBenchmarking ${n.toLocaleString()} events...`);
    const result = await runBenchmark(n);
    results.push(result);

    console.log(`  Write:      ${result.writeMs.toLocaleString()}ms`);
    console.log(`  Aggregate:  ${result.aggregateMs.toLocaleString()}ms  (${result.throughput.toLocaleString()} events/sec)`);
    console.log(`  Metrics:    ${result.metricsMs.toLocaleString()}ms`);
    console.log(`  Total:      ${result.totalMs.toLocaleString()}ms`);
    console.log(`  Heap after: ${result.heapAfterMB}MB`);
  }

  console.log('\n' + '─'.repeat(70));
  console.log('Summary:');
  console.log(`${'Events'.padEnd(12)} ${'Write(ms)'.padStart(10)} ${'Agg(ms)'.padStart(10)} ${'Metrics(ms)'.padStart(12)} ${'Events/sec'.padStart(12)} ${'Heap(MB)'.padStart(10)}`);
  for (const r of results) {
    console.log(
      `${r.n.toLocaleString().padEnd(12)} ` +
      `${r.writeMs.toLocaleString().padStart(10)} ` +
      `${r.aggregateMs.toLocaleString().padStart(10)} ` +
      `${r.metricsMs.toLocaleString().padStart(12)} ` +
      `${r.throughput.toLocaleString().padStart(12)} ` +
      `${r.heapAfterMB.toString().padStart(10)}`
    );
  }

  console.log('\nBaseline targets:');
  console.log('  Aggregation throughput: > 100K events/sec');
  console.log('  Heap at 1M events:      < 500MB');
  console.log('  Heap at 5M events:      < 1GB');

  // Assertions (fail the script if targets are missed)
  let passed = true;
  for (const r of results) {
    if (r.throughput < 100_000) {
      console.error(`\n❌ FAIL: ${r.n.toLocaleString()} events — throughput ${r.throughput.toLocaleString()} < 100K events/sec`);
      passed = false;
    }
    if (r.n === 1_000_000 && r.heapAfterMB > 500) {
      console.error(`\n❌ FAIL: 1M events — heap ${r.heapAfterMB}MB > 500MB target`);
      passed = false;
    }
    if (r.n === 5_000_000 && r.heapAfterMB > 1024) {
      console.error(`\n❌ FAIL: 5M events — heap ${r.heapAfterMB}MB > 1GB target`);
      passed = false;
    }
  }
  if (passed) {
    console.log('\n✅ All scalability targets met.');
  } else {
    process.exit(1);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
