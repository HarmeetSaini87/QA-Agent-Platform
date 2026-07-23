/**
 * operationalSink.ts — Operational Platform (Bucket A, WP-O2)
 *
 * The persistence boundary for the Operational Platform. Sits between the
 * producers (Healing / Resolver / Widget) and the storage backend, consuming the
 * FROZEN PR-3 Operational Envelope.
 *
 * Mirrors the WidgetTelemetrySink / NDJSONWidgetSink pattern
 * (src/widget/telemetry/widgetTelemetrySink.ts) — same shape, two deliberate
 * differences, both frozen for WP-O2:
 *
 *   1. PRODUCER-ROUTED. The envelope carries `producer` as a mandatory PR-3
 *      discriminator, so the RECORD chooses its stream — never the caller. One
 *      sink fans the three streams. Three per-producer classes would differ only
 *      by a path literal (that is configuration, not behaviour) and would let a
 *      caller emit a healing envelope through the resolver sink. Here that
 *      mismatch is unrepresentable.
 *
 *   2. VALIDATE-ON-WRITE. Every envelope passes the WP-O1 dataset gate before it
 *      is written, so PR-4's "0 schema violations" holds by construction at the
 *      boundary rather than depending on every producer behaving. Invalid records
 *      never reach disk.
 *
 * Sinks in WP-O2:
 *   NDJSONOperationalSink  — append-only, producer- and date-partitioned (primary)
 *   MemoryOperationalSink  — in-memory accumulation (tests, diagnostics)
 *   NoOpOperationalSink    — discards all events (disable without unwiring)
 *   ConsoleOperationalSink — logs events as JSON (development / debugging)
 *
 * Storage layout (NDJSONOperationalSink):
 *   data/operational/
 *     healing/2026/07/2026-07-16.ndjson
 *     resolver/2026/07/2026-07-16.ndjson
 *     widget/2026/07/2026-07-16.ndjson
 *
 * ADR-002 Decision 1: sink failures must never propagate to the engine. The
 * engine is FROZEN and emits fire-and-forget; every emit() swallows its errors.
 */

import * as fs   from 'fs';
import * as path from 'path';
import { validateOperationalEnvelope } from './operationalEnvelopeValidator';
import type { OperationalEnvelope } from './types/operationalEnvelope';

// ── OperationalSink contract ──────────────────────────────────────────────────
// emit() is always async. Implementations may buffer, batch, or flush.
// Implementations must never throw: swallow errors and log internally.
//
// This interface is the swap point for future backends (SQLite, Elastic, cloud).
// The emit API does not change when the backend does.

export interface OperationalSink {
  emit(envelope: OperationalEnvelope): Promise<void>;
}

// ── NDJSONOperationalSink ─────────────────────────────────────────────────────
// Appends one JSON line per envelope to producer- and date-partitioned files.
// Files are append-only — no locking needed for single-process writes.
// Directories are created on first write (no upfront setup required).
//
// Path pattern:
//   <baseDir>/<producer>/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson

/** The one operational stream root. Exported so readers (WP-O7) and this writer cannot drift apart. */
export const DEFAULT_OPERATIONAL_DIR = path.join(process.cwd(), 'data', 'operational');

export class NDJSONOperationalSink implements OperationalSink {
  private readonly baseDir: string;

  constructor(baseDir = DEFAULT_OPERATIONAL_DIR) {
    this.baseDir = baseDir;
  }

  async emit(envelope: OperationalEnvelope): Promise<void> {
    // Gate first: a rejected record must not even create its partition directory.
    const result = validateOperationalEnvelope(envelope);
    if (!result.valid) {
      console.warn('[NDJSONOperationalSink] Rejected invalid envelope:', result.errors);
      return;
    }

    try {
      // Serialise before mkdir so a non-serialisable payload cannot leave an
      // empty partition directory behind.
      const line     = JSON.stringify(envelope) + '\n';
      const filePath = this._filePath(envelope);
      // FULLY SYNCHRONOUS — deliberately. emit() runs to completion before it
      // returns, which buys two things an `await fsp.mkdir` cannot:
      //   1. No shutdown race. An await here reopens the exact window the sync
      //      append exists to close: a process exiting between emit() and the
      //      mkdir resolving loses the record.
      //   2. Deterministic order. Producers emit a batch fire-and-forget without
      //      awaiting; an await here makes the batch race and land out of order,
      //      whichever mkdir resolves first.
      // Cost is one cheap mkdir syscall per event — and we already block on the
      // append, so the async mkdir bought nothing while keeping both hazards.
      // This mirrors the engine's own heal-log write (run-spawner.ts).
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, line, 'utf8');
    } catch (e) {
      console.warn('[NDJSONOperationalSink] Failed to persist envelope:', (e as Error).message);
    }
  }

  private _filePath(envelope: OperationalEnvelope): string {
    // Partition on occurredAt, NOT persistedAt. The Correlation Law joins the
    // three streams by occurrence, so a late or buffered write must not split a
    // correlated set across two date partitions.
    const d    = new Date(envelope.occurredAt);
    const yyyy = d.getUTCFullYear().toString();
    const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(d.getUTCDate()).padStart(2, '0');
    return path.join(this.baseDir, envelope.producer, yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
  }

  /** The path that would be written for an envelope — useful for tests and the WP-O6 index. */
  resolveFilePath(envelope: OperationalEnvelope): string {
    return this._filePath(envelope);
  }
}

// ── MemoryOperationalSink ─────────────────────────────────────────────────────
// TEST UTILITY — NOT production-equivalent. Do not reason about production
// behaviour from this class.
//
// Accumulates envelopes in memory; never writes to disk. It INTENTIONALLY DOES
// NOT VALIDATE: unit tests must stay free to push deliberately malformed
// envelopes through it. The validate-on-write guarantee ("invalid records never
// reach disk") is a property of the DISK boundary — NDJSONOperationalSink — and
// substituting this sink does not carry that guarantee with it.

export class MemoryOperationalSink implements OperationalSink {
  private readonly _events: OperationalEnvelope[] = [];

  async emit(envelope: OperationalEnvelope): Promise<void> {
    this._events.push(envelope);
  }

  /** All accumulated envelopes — read-only snapshot. */
  get events(): readonly OperationalEnvelope[] {
    return this._events;
  }

  /** Clears all accumulated envelopes. */
  clear(): void {
    this._events.length = 0;
  }
}

// ── NoOpOperationalSink ───────────────────────────────────────────────────────
// Discards all envelopes silently. Used to disable operational emission without
// unwiring the producers (WP-O3/O4/O5 emit calls stay in place).

export class NoOpOperationalSink implements OperationalSink {
  async emit(_envelope: OperationalEnvelope): Promise<void> {
    // intentional no-op
  }
}

// ── ConsoleOperationalSink ────────────────────────────────────────────────────
// Logs envelopes as formatted JSON to console.warn.
// Development and debugging only — not for production use.

export class ConsoleOperationalSink implements OperationalSink {
  async emit(envelope: OperationalEnvelope): Promise<void> {
    console.warn('[OperationalEvent]', JSON.stringify(envelope, null, 2));
  }
}

// ── Default singleton sink ────────────────────────────────────────────────────
// Production path for WP-O3/O4 wiring. Test code should construct its own
// MemoryOperationalSink.
export const defaultOperationalNDJSONSink = new NDJSONOperationalSink();
