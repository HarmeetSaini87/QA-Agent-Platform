/**
 * telemetrySink.test.ts — MF-03: Telemetry Sink Durability & Ordering
 *
 * First tests for the resolver telemetry sink (none existed).
 *
 * NDJSONSink runs inside the Playwright SPEC PROCESS, which exits when the run
 * ends. Two observable behaviours follow from that and are pinned here:
 *
 *   1. ORDERING. The emitter does not await persist(). If persist() yields
 *      internally before writing, concurrent first writes interleave and records
 *      land in nondeterministic order.
 *   2. DURABILITY. Any yield between persist() being called and the bytes being
 *      written is a window in which the spec process can exit and drop the event.
 *
 * Both collapse to one property: persist() must complete its write before it
 * returns. TS-1xx and TS-2xx assert that WITHOUT awaiting, which is exactly how
 * the production caller invokes it.
 *
 *   TS-1xx  ordering under un-awaited concurrent writes
 *   TS-2xx  durability — the write is complete when persist() returns
 *   TS-3xx  record shape + date partitioning (regression pins)
 *   TS-4xx  failure isolation — never propagates to the test runner
 *   TS-5xx  MemorySink
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import { NDJSONSink, MemorySink } from '../telemetrySink';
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

let baseDir: string;
beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsink-')); });
afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); vi.restoreAllMocks(); });

function readRecords(): any[] {
  const f = path.join(baseDir, 'resolution', '2026', '07', '2026-07-16.ndjson');
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l));
}

// ── TS-1xx: ordering ──────────────────────────────────────────────────────────

describe('TS-1xx ordering under un-awaited concurrent writes', () => {
  it('TS-101: an un-awaited burst lands in call order', () => {
    // Nothing is awaited here, on purpose — this mirrors the production caller.
    // A yield inside persist() lets the writes interleave and reorder.
    const sink = new NDJSONSink(baseDir);
    void sink.persist(event({ stepId: 'step-1' }));
    void sink.persist(event({ stepId: 'step-2' }));
    void sink.persist(event({ stepId: 'step-3' }));
    expect(readRecords().map(r => r.stepId)).toEqual(['step-1', 'step-2', 'step-3']);
  });

  it('TS-102: a 20-event burst preserves order and loses nothing', () => {
    const sink = new NDJSONSink(baseDir);
    const ids  = Array.from({ length: 20 }, (_, i) => `step-${i}`);
    ids.forEach(stepId => void sink.persist(event({ stepId })));
    expect(readRecords().map(r => r.stepId)).toEqual(ids);
  });
});

// ── TS-2xx: durability ────────────────────────────────────────────────────────

describe('TS-2xx durability — write completes before persist() returns', () => {
  it('TS-201: the record is on disk immediately, with no tick awaited', () => {
    // The spec process can exit the moment persist() returns. Anything not yet
    // written at that instant is lost, so "on disk with zero ticks" is the
    // property that makes the sink safe in a short-lived process.
    const sink = new NDJSONSink(baseDir);
    void sink.persist(event());
    expect(readRecords()).toHaveLength(1);
  });

  it('TS-202: the partition directory exists immediately too', () => {
    const sink = new NDJSONSink(baseDir);
    void sink.persist(event());
    expect(fs.existsSync(path.join(baseDir, 'resolution', '2026', '07'))).toBe(true);
  });

  it('TS-203: first-write-of-day is durable — the dir is created and written in one go', () => {
    // Directory creation happens on the FIRST event of each day. If that step
    // yields, every event racing behind it is exposed to the same exit window.
    const sink = new NDJSONSink(baseDir);
    expect(fs.existsSync(path.join(baseDir, 'resolution'))).toBe(false);
    void sink.persist(event({ stepId: 'first-of-day' }));
    expect(readRecords().map(r => r.stepId)).toEqual(['first-of-day']);
  });
});

// ── TS-3xx: record shape + partitioning (regression pins) ─────────────────────

describe('TS-3xx record shape + date partitioning', () => {
  it('TS-301: writes the event verbatim as one JSON line', () => {
    const sink = new NDJSONSink(baseDir);
    const e    = event();
    void sink.persist(e);
    expect(readRecords()).toEqual([e]);
  });

  it('TS-302: partitions <baseDir>/resolution/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson in UTC', () => {
    const sink = new NDJSONSink(baseDir);
    expect(sink.resolveFilePath(TS_MS))
      .toBe(path.join(baseDir, 'resolution', '2026', '07', '2026-07-16.ndjson'));
  });

  it('TS-303: zero-pads month and day', () => {
    const sink = new NDJSONSink(baseDir);
    expect(sink.resolveFilePath(Date.UTC(2026, 0, 5, 12)))
      .toBe(path.join(baseDir, 'resolution', '2026', '01', '2026-01-05.ndjson'));
  });

  it('TS-304: rolls to a new file across a day boundary', () => {
    const sink = new NDJSONSink(baseDir);
    void sink.persist(event());
    void sink.persist(event({ timestamp: Date.UTC(2026, 6, 17, 10) }));
    expect(readRecords()).toHaveLength(1);
    expect(fs.existsSync(path.join(baseDir, 'resolution', '2026', '07', '2026-07-17.ndjson'))).toBe(true);
  });

  it('TS-305: every line is newline-terminated and independently parseable', () => {
    const sink = new NDJSONSink(baseDir);
    void sink.persist(event());
    void sink.persist(event());
    const raw = fs.readFileSync(path.join(baseDir, 'resolution', '2026', '07', '2026-07-16.ndjson'), 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trim().split('\n')).toHaveLength(2);
  });
});

// ── TS-4xx: failure isolation ─────────────────────────────────────────────────

describe('TS-4xx failure isolation — never surfaces to the test runner', () => {
  it('TS-401: an unwritable path resolves instead of throwing', async () => {
    fs.writeFileSync(path.join(baseDir, 'resolution'), 'blocker', 'utf8'); // file where dir must go
    const sink = new NDJSONSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(sink.persist(event())).resolves.toBeUndefined();
  });

  it('TS-402: an I/O failure is warned, not silent', async () => {
    fs.writeFileSync(path.join(baseDir, 'resolution'), 'blocker', 'utf8');
    const sink = new NDJSONSink(baseDir);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.persist(event());
    expect(warn).toHaveBeenCalledOnce();
  });

  it('TS-403: one failed write does not stop the next good one', async () => {
    const sink = new NDJSONSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cyclic: any = { self: null }; cyclic.self = cyclic;
    await sink.persist(event({ recoveryStrategy: cyclic }));
    await sink.persist(event({ stepId: 'survivor' }));
    expect(readRecords().map(r => r.stepId)).toEqual(['survivor']);
  });
});

// ── TS-5xx: MemorySink ────────────────────────────────────────────────────────

describe('TS-5xx MemorySink', () => {
  it('TS-501: accumulates in order and never writes to disk', async () => {
    const sink = new MemorySink();
    await sink.persist(event({ stepId: 'a' }));
    await sink.persist(event({ stepId: 'b' }));
    expect(sink.events.map(e => e.stepId)).toEqual(['a', 'b']);
    expect(fs.readdirSync(baseDir)).toEqual([]);
  });

  it('TS-502: clear() empties the buffer', async () => {
    const sink = new MemorySink();
    await sink.persist(event());
    sink.clear();
    expect(sink.events).toEqual([]);
  });
});
