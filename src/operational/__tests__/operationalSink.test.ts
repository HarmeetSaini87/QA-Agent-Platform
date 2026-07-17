/**
 * operationalSink.test.ts — Operational Platform WP-O2
 *
 * The persistence boundary. Tests the OperationalSink contract and its NDJSON
 * implementation, with two frozen decisions front and center:
 *
 *   1. Producer-routed: the ENVELOPE chooses its stream, never the caller.
 *      A healing envelope physically cannot land in the resolver stream.
 *   2. Validate-on-write: invalid envelopes never reach disk (PR-4 "0 schema
 *      violations" true by construction, not by hoping producers behave).
 *
 *   OS-1xx  NDJSON record shape (envelope-per-line, append-only)
 *   OS-2xx  producer routing — stream = envelope.producer by construction
 *   OS-3xx  date partitioning (<baseDir>/<producer>/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson)
 *   OS-4xx  validation gate — invalid records never reach disk
 *   OS-5xx  failure isolation — emit never throws (ADR-002 Decision 1)
 *   OS-6xx  Memory / NoOp / Console sinks
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import {
  NDJSONOperationalSink,
  MemoryOperationalSink,
  NoOpOperationalSink,
  ConsoleOperationalSink,
  type OperationalSink,
} from '../operationalSink';
import {
  OPERATIONAL_ENVELOPE_VERSION,
  type OperationalEnvelope,
  type OperationalProducer,
} from '../types/operationalEnvelope';

// 2026-07-16T10:00:00.000Z — a fixed, UTC-unambiguous occurrence instant.
const OCCURRED_AT = Date.UTC(2026, 6, 16, 10, 0, 0);

function envelope(over: Partial<OperationalEnvelope> = {}): OperationalEnvelope {
  return {
    envelopeVersion: OPERATIONAL_ENVELOPE_VERSION,
    eventId:         '018f1a2b-3c4d-7e5f-8a9b-0c1d2e3f4a5b', // UUID v7
    producer:        'healing',
    producerVersion: 1,
    locatorId:       'loc-123',
    operationId:     'run-abc',
    stepId:          'step-1',
    pageKey:         'https://app.test/page',
    occurredAt:      OCCURRED_AT,
    persistedAt:     OCCURRED_AT + 50,
    payload:         { tier: 'T2' },
    ...over,
  };
}

let baseDir: string;

beforeEach(() => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-sink-'));
});
afterEach(() => {
  fs.rmSync(baseDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Reads a stream's file for the canonical test date, parsed line-by-line. */
function readStream(producer: OperationalProducer): unknown[] {
  const file = path.join(baseDir, producer, '2026', '07', '2026-07-16.ndjson');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8')
    .split('\n')
    .filter(l => l.trim() !== '')
    .map(l => JSON.parse(l));
}

// ── OS-1xx: NDJSON record shape ───────────────────────────────────────────────

describe('OS-1xx NDJSON record shape', () => {
  it('OS-101: writes the envelope verbatim as one JSON line', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    const e    = envelope();
    await sink.emit(e);
    expect(readStream('healing')).toEqual([e]);
  });

  it('OS-102: appends — never truncates a prior record', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    await sink.emit(envelope({ locatorId: 'loc-1' }));
    await sink.emit(envelope({ locatorId: 'loc-2' }));
    await sink.emit(envelope({ locatorId: 'loc-3' }));
    expect(readStream('healing').map((r: any) => r.locatorId)).toEqual(['loc-1', 'loc-2', 'loc-3']);
  });

  it('OS-103: every line is independently parseable (newline-terminated)', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    await sink.emit(envelope());
    await sink.emit(envelope());
    const raw = fs.readFileSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'), 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trim().split('\n')).toHaveLength(2);
  });

  it('OS-105: an UN-AWAITED batch lands in emit order — emit() completes synchronously', () => {
    // Producers emit fire-and-forget and never await. Nothing here awaits, on
    // purpose: if emit() ever yields internally (e.g. `await fsp.mkdir`), the
    // batch races and lands out of order, and the process can exit between
    // emit() and the write. Both hazards are what this pins.
    const sink = new NDJSONOperationalSink(baseDir);
    void sink.emit(envelope({ locatorId: 'loc-1' }));
    void sink.emit(envelope({ locatorId: 'loc-2' }));
    void sink.emit(envelope({ locatorId: 'loc-3' }));
    // Read immediately, with no tick in between — the records must already be there.
    expect(readStream('healing').map((r: any) => r.locatorId)).toEqual(['loc-1', 'loc-2', 'loc-3']);
  });

  it('OS-104: creates the partition directory on first write (no upfront setup)', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    expect(fs.existsSync(path.join(baseDir, 'healing'))).toBe(false);
    await sink.emit(envelope());
    expect(fs.existsSync(path.join(baseDir, 'healing', '2026', '07'))).toBe(true);
  });
});

// ── OS-2xx: producer routing (the frozen WP-O2 decision) ──────────────────────

describe('OS-2xx producer routing — the envelope chooses its stream', () => {
  it.each<OperationalProducer>(['healing', 'resolver', 'widget'])(
    'OS-201: a %s envelope lands in the %s stream',
    async (producer) => {
      const sink = new NDJSONOperationalSink(baseDir);
      await sink.emit(envelope({ producer }));
      expect(readStream(producer)).toHaveLength(1);
    },
  );

  it('OS-202: one sink instance fans three producers into three separate streams', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    await sink.emit(envelope({ producer: 'healing'  }));
    await sink.emit(envelope({ producer: 'resolver' }));
    await sink.emit(envelope({ producer: 'widget'   }));
    expect(readStream('healing')).toHaveLength(1);
    expect(readStream('resolver')).toHaveLength(1);
    expect(readStream('widget')).toHaveLength(1);
  });

  it('OS-203: a stream contains only its own producer — mismatch is unrepresentable', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    await sink.emit(envelope({ producer: 'healing'  }));
    await sink.emit(envelope({ producer: 'resolver' }));
    expect(readStream('healing').map((r: any) => r.producer)).toEqual(['healing']);
    expect(readStream('resolver').map((r: any) => r.producer)).toEqual(['resolver']);
  });

  it('OS-204: resolveFilePath derives the stream from the envelope, not an argument', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    expect(sink.resolveFilePath(envelope({ producer: 'widget' })))
      .toBe(path.join(baseDir, 'widget', '2026', '07', '2026-07-16.ndjson'));
  });
});

// ── OS-3xx: date partitioning ─────────────────────────────────────────────────

describe('OS-3xx date partitioning', () => {
  it('OS-301: partitions <producer>/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    expect(sink.resolveFilePath(envelope()))
      .toBe(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'));
  });

  it('OS-302: partitions on occurredAt, not persistedAt — correlated events stay co-located', () => {
    // An event that occurred on the 16th but was written on the 17th belongs to
    // the 16th: the Correlation Law joins the three streams by occurrence, so a
    // late write must not split a correlated set across two partitions.
    const sink = new NDJSONOperationalSink(baseDir);
    const late = envelope({
      occurredAt:  OCCURRED_AT,
      persistedAt: Date.UTC(2026, 6, 17, 3, 0, 0),
    });
    expect(sink.resolveFilePath(late))
      .toBe(path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson'));
  });

  it('OS-303: uses UTC — never the host timezone', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    // 23:30 UTC on the 16th stays on the 16th regardless of the runner's offset.
    const e = envelope({ occurredAt: Date.UTC(2026, 6, 16, 23, 30), persistedAt: Date.UTC(2026, 6, 16, 23, 30) });
    expect(sink.resolveFilePath(e)).toContain(path.join('2026', '07', '2026-07-16.ndjson'));
  });

  it('OS-304: zero-pads month and day', () => {
    const sink = new NDJSONOperationalSink(baseDir);
    const e = envelope({ occurredAt: Date.UTC(2026, 0, 5, 12), persistedAt: Date.UTC(2026, 0, 5, 12) });
    expect(sink.resolveFilePath(e)).toBe(path.join(baseDir, 'healing', '2026', '01', '2026-01-05.ndjson'));
  });

  it('OS-305: rolls to a new file across a day boundary', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    await sink.emit(envelope({ occurredAt: OCCURRED_AT, persistedAt: OCCURRED_AT }));
    const next = Date.UTC(2026, 6, 17, 10, 0, 0);
    await sink.emit(envelope({ occurredAt: next, persistedAt: next }));
    expect(readStream('healing')).toHaveLength(1);
    expect(fs.existsSync(path.join(baseDir, 'healing', '2026', '07', '2026-07-17.ndjson'))).toBe(true);
  });
});

// ── OS-4xx: validation gate — invalid never reaches disk ──────────────────────

describe('OS-4xx validation gate', () => {
  it('OS-401: rejects an envelope with no locatorId (Operational Correlation Law)', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ locatorId: '' }));
    expect(readStream('healing')).toEqual([]);
  });

  it('OS-402: rejects a malformed eventId (not UUID v7)', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ eventId: 'not-a-uuid' }));
    expect(readStream('healing')).toEqual([]);
  });

  it('OS-403: rejects persistedAt < occurredAt', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ persistedAt: OCCURRED_AT - 1000 }));
    expect(readStream('healing')).toEqual([]);
  });

  it('OS-404: a rejected record does not create the partition file', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ locatorId: '' }));
    expect(fs.existsSync(path.join(baseDir, 'healing'))).toBe(false);
  });

  it('OS-405: warns with the validation errors so rejects are diagnosable', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ locatorId: '' }));
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls[0])).toContain('locatorId');
  });

  it('OS-406: rejecting one record does not poison the next valid one', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ locatorId: '' }));
    await sink.emit(envelope({ locatorId: 'loc-ok' }));
    expect(readStream('healing').map((r: any) => r.locatorId)).toEqual(['loc-ok']);
  });

  it('OS-407: rejects an unknown producer rather than inventing a stream directory', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope({ producer: 'rogue' as OperationalProducer }));
    expect(fs.existsSync(path.join(baseDir, 'rogue'))).toBe(false);
  });
});

// ── OS-5xx: failure isolation (ADR-002 Decision 1) ────────────────────────────

describe('OS-5xx failure isolation — emit never throws', () => {
  it('OS-501: a rejected envelope resolves rather than throwing', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(sink.emit(envelope({ locatorId: '' }))).resolves.toBeUndefined();
  });

  it('OS-502: an unwritable path is swallowed — the engine never sees an I/O error', async () => {
    // Plant a FILE where the producer DIRECTORY needs to be → mkdir fails.
    fs.writeFileSync(path.join(baseDir, 'healing'), 'blocker', 'utf8');
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(sink.emit(envelope())).resolves.toBeUndefined();
  });

  it('OS-503: an I/O failure is warned, not silent', async () => {
    fs.writeFileSync(path.join(baseDir, 'healing'), 'blocker', 'utf8');
    const sink = new NDJSONOperationalSink(baseDir);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sink.emit(envelope());
    expect(warn).toHaveBeenCalledOnce();
  });

  it('OS-504: a non-serialisable payload is swallowed, not thrown', async () => {
    const sink = new NDJSONOperationalSink(baseDir);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cyclic: any = { self: null };
    cyclic.self = cyclic;
    await expect(sink.emit(envelope({ payload: cyclic }))).resolves.toBeUndefined();
    expect(readStream('healing')).toEqual([]);
  });
});

// ── OS-6xx: Memory / NoOp / Console sinks ─────────────────────────────────────

describe('OS-6xx auxiliary sinks', () => {
  it('OS-601: MemoryOperationalSink accumulates in order and never writes to disk', async () => {
    const sink = new MemoryOperationalSink();
    await sink.emit(envelope({ locatorId: 'loc-1' }));
    await sink.emit(envelope({ locatorId: 'loc-2' }));
    expect(sink.events.map(e => e.locatorId)).toEqual(['loc-1', 'loc-2']);
    expect(fs.readdirSync(baseDir)).toEqual([]);
  });

  it('OS-602: MemoryOperationalSink.clear() empties the buffer', async () => {
    const sink = new MemoryOperationalSink();
    await sink.emit(envelope());
    sink.clear();
    expect(sink.events).toEqual([]);
  });

  it('OS-603: NoOpOperationalSink discards silently', async () => {
    const sink = new NoOpOperationalSink();
    await expect(sink.emit(envelope())).resolves.toBeUndefined();
  });

  it('OS-604: ConsoleOperationalSink logs the envelope', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await new ConsoleOperationalSink().emit(envelope({ locatorId: 'loc-console' }));
    expect(JSON.stringify(warn.mock.calls[0])).toContain('loc-console');
  });

  it('OS-605: every sink satisfies the OperationalSink contract interchangeably', async () => {
    const sinks: OperationalSink[] = [
      new NDJSONOperationalSink(baseDir),
      new MemoryOperationalSink(),
      new NoOpOperationalSink(),
    ];
    for (const s of sinks) await expect(s.emit(envelope())).resolves.toBeUndefined();
  });
});
