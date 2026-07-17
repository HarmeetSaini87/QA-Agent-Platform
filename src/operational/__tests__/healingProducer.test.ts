/**
 * healingProducer.test.ts — Operational Platform (WP-O3)
 *
 * The first producer. Maps the engine's existing HealEvent onto the frozen PR-3
 * envelope and emits it fire-and-forget at the heal-log persistence boundary.
 *
 * The engine is FROZEN: this module must be additive and must never let a
 * failure escape back into the run (ADR-002 Decision 1). HP-3xx is the suite
 * that actually protects that.
 *
 *   HP-1xx  HealEvent -> envelope mapping
 *   HP-2xx  Operational Correlation Law + OQ-3 operationId normalization
 *   HP-3xx  failure isolation — the engine never sees an error
 *   HP-4xx  end-to-end through the real sink (the pipeline WP-O3 exists to prove)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs   from 'fs';
import * as os   from 'os';
import * as path from 'path';
import {
  toHealingEnvelope,
  emitHealingEvents,
  HEALING_PRODUCER_VERSION,
} from '../producers/healingProducer';
import { MemoryOperationalSink, NDJSONOperationalSink } from '../operationalSink';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';
import { UUID_V7_RE } from '../types/operationalEnvelope';
import type { HealEvent } from '../../ui/helpers/types';

const AT_ISO = '2026-07-16T10:00:00.000Z';
const AT_MS  = Date.parse(AT_ISO);

function healEvent(over: Partial<HealEvent> = {}): HealEvent {
  return {
    stepOrder:   3,
    keyword:     'click',
    locatorId:   'loc-123',
    healed:      '#new-btn',
    healedType:  'css',
    confidence:  87,
    tier:        'T2',
    at:          AT_ISO,
    runId:       'run-abc',
    projectId:   'proj-1',
    suiteName:   'Checkout',
    scriptTitle: 'Add to cart',
    tcId:        'TC-101',
    locatorName: 'Submit button',
    oldSelector: '#old-btn',
    ...over,
  };
}

afterEach(() => vi.restoreAllMocks());

// ── HP-1xx: mapping ───────────────────────────────────────────────────────────

describe('HP-1xx HealEvent -> envelope mapping', () => {
  it('HP-101: declares the healing producer and its payload version', () => {
    const e = toHealingEnvelope(healEvent());
    expect(e.producer).toBe('healing');
    expect(e.producerVersion).toBe(HEALING_PRODUCER_VERSION);
  });

  it('HP-102: occurredAt is parsed from the heal-time `at` stamp, not the clock', () => {
    // `at` is stamped in the spec process when the heal happened; using Date.now()
    // here would record when the RUN FINISHED, since attachHealEvents runs
    // post-test. That would corrupt every latency measurement downstream.
    vi.useFakeTimers().setSystemTime(AT_MS + 600_000);
    expect(toHealingEnvelope(healEvent()).occurredAt).toBe(AT_MS);
    vi.useRealTimers();
  });

  it('HP-103: stepId carries stepOrder as a string (the only step scope healing has)', () => {
    expect(toHealingEnvelope(healEvent({ stepOrder: 7 })).stepId).toBe('7');
  });

  it('HP-104: stepOrder 0 maps to "0", not null — 0 is a real ordinal', () => {
    expect(toHealingEnvelope(healEvent({ stepOrder: 0 })).stepId).toBe('0');
  });

  it('HP-105: pageKey is null — HealEvent carries no page scope today', () => {
    expect(toHealingEnvelope(healEvent()).pageKey).toBeNull();
  });

  it('HP-106: the whole HealEvent rides as payload, unrewritten (producers own their payload)', () => {
    const ev = healEvent();
    expect(toHealingEnvelope(ev).payload).toBe(ev);
  });

  it('HP-107: stamps a UUID v7 eventId via the canonical factory', () => {
    expect(toHealingEnvelope(healEvent()).eventId).toMatch(UUID_V7_RE);
  });

  it.each<HealEvent['tier']>(['T2', 'T3', 'T4', 'T4-pending'])(
    'HP-108: emits tier %s — a requested heal is an occurrence too',
    (tier) => {
      expect(validateOperationalEnvelope(toHealingEnvelope(healEvent({ tier })))).toEqual({ valid: true, errors: [] });
    },
  );
});

// ── HP-2xx: correlation ───────────────────────────────────────────────────────

describe('HP-2xx correlation', () => {
  it('HP-201: locatorId is the spine — carried straight through (Correlation Law)', () => {
    expect(toHealingEnvelope(healEvent({ locatorId: 'loc-xyz' })).locatorId).toBe('loc-xyz');
  });

  it('HP-202: healing runId is normalized to the neutral operationId (OQ-3)', () => {
    expect(toHealingEnvelope(healEvent({ runId: 'run-999' })).operationId).toBe('run-999');
  });

  it('HP-203: a missing runId becomes null, never undefined or ""', () => {
    expect(toHealingEnvelope(healEvent({ runId: undefined })).operationId).toBeNull();
  });
});

// ── HP-3xx: failure isolation (the engine is FROZEN) ──────────────────────────

describe('HP-3xx failure isolation — the engine never sees an error', () => {
  it('HP-301: emitHealingEvents returns void, not a promise the engine must await', () => {
    expect(emitHealingEvents([healEvent()], new MemoryOperationalSink())).toBeUndefined();
  });

  it('HP-302: a throwing sink never propagates to the caller', () => {
    const exploding = { emit: () => { throw new Error('disk on fire'); } };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => emitHealingEvents([healEvent()], exploding as any)).not.toThrow();
  });

  it('HP-303: a sink returning a rejected promise does not surface an unhandled rejection', async () => {
    const rejecting = { emit: () => Promise.reject(new Error('async boom')) };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => emitHealingEvents([healEvent()], rejecting as any)).not.toThrow();
    await new Promise(r => setImmediate(r)); // let the rejection settle
  });

  it('HP-304: a malformed event does not stop the surviving events from emitting', () => {
    const sink = new MemoryOperationalSink();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitHealingEvents(
      [healEvent({ locatorId: 'loc-1' }), null as any, healEvent({ locatorId: 'loc-2' })],
      sink,
    );
    expect(sink.events.map(e => e.locatorId)).toEqual(['loc-1', 'loc-2']);
  });

  it('HP-305: an empty batch is a no-op', () => {
    const sink = new MemoryOperationalSink();
    emitHealingEvents([], sink);
    expect(sink.events).toEqual([]);
  });

  it('HP-306: emits one envelope per event — envelope-per-record, not one batch blob', () => {
    const sink = new MemoryOperationalSink();
    emitHealingEvents([healEvent(), healEvent(), healEvent()], sink);
    expect(sink.events).toHaveLength(3);
  });
});

// ── HP-4xx: end-to-end through the real sink ──────────────────────────────────

describe('HP-4xx end-to-end — Healing -> Envelope -> Sink', () => {
  let baseDir: string;
  beforeEach(() => { baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-prod-')); });
  afterEach(()  => { fs.rmSync(baseDir, { recursive: true, force: true }); });

  // emitHealingEvents is deliberately fire-and-forget: it returns BEFORE the sink
  // finishes writing (the sink awaits mkdir). The engine must never await
  // telemetry — so the test is what waits, not the producer.
  function readLines(file: string): string[] {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split('\n').filter(l => l.trim() !== '');
  }
  /**
   * Poll until `file` holds `n` records. Polls the CONDITION rather than sleeping
   * a fixed interval: a fixed sleep passes alone and flakes under a loaded suite,
   * which is exactly how this helper's first version broke.
   */
  async function waitForLines(file: string, n: number, timeoutMs = 3000): Promise<string[]> {
    const started = Date.now();
    let lines = readLines(file);
    while (lines.length < n && Date.now() - started < timeoutMs) {
      await new Promise(r => setTimeout(r, 5));
      lines = readLines(file);
    }
    return lines;
  }
  /** Give a rejected emit every chance to (wrongly) write before asserting absence. */
  const settle = () => new Promise(r => setTimeout(r, 100));

  it('HP-401: a heal event lands in the healing stream, partitioned by occurrence', async () => {
    emitHealingEvents([healEvent()], new NDJSONOperationalSink(baseDir));
    const file  = path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson');
    const lines = await waitForLines(file, 1);
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]);
    expect(rec).toMatchObject({
      producer:    'healing',
      locatorId:   'loc-123',
      operationId: 'run-abc',
      stepId:      '3',
      occurredAt:  AT_MS,
      payload:     { tier: 'T2', keyword: 'click', healed: '#new-btn' },
    });
  });

  it('HP-402: an unparseable `at` is rejected at the sink, not written as NaN', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitHealingEvents([healEvent({ at: 'not-a-date' })], new NDJSONOperationalSink(baseDir));
    await settle();
    expect(fs.existsSync(path.join(baseDir, 'healing'))).toBe(false);
  });

  it('HP-403: an event with no locatorId is rejected — Correlation Law holds end-to-end', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitHealingEvents([healEvent({ locatorId: '' })], new NDJSONOperationalSink(baseDir));
    await settle();
    expect(fs.existsSync(path.join(baseDir, 'healing'))).toBe(false);
  });

  it('HP-404: a mixed batch writes only the valid events, in order', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    emitHealingEvents(
      [healEvent({ locatorId: 'loc-1' }), healEvent({ locatorId: '' }), healEvent({ locatorId: 'loc-2' })],
      new NDJSONOperationalSink(baseDir),
    );
    const file  = path.join(baseDir, 'healing', '2026', '07', '2026-07-16.ndjson');
    const lines = await waitForLines(file, 2);
    expect(lines.map(l => JSON.parse(l).locatorId)).toEqual(['loc-1', 'loc-2']);
  });
});
