/**
 * telemetrySink.ts — Phase 5A: Telemetry Persistence Abstraction
 *
 * TelemetrySink is the persistence boundary for the Telemetry Platform.
 * It sits between the PersistingTelemetryEmitter (which transforms
 * ResolutionTelemetry → ResolutionEvent) and the storage backend.
 *
 * Following platform conventions:
 *   - Interface-first: sinks are pluggable, not hardcoded
 *   - Provider pattern: all sinks implement the same contract
 *   - Isolation: sink failure must never surface to the test runner
 *
 * Sinks in Phase 5A:
 *   NDJSONSink    — append-only, date-partitioned NDJSON files (primary)
 *   MemorySink    — in-memory accumulation (tests, diagnostics)
 *
 * Future sinks (implement TelemetrySink, add to registry if needed):
 *   SQLiteSink, ElasticSink, CloudSink
 *
 * Storage layout (NDJSONSink):
 *   data/telemetry/
 *     resolution/
 *       2026/07/2026-07-08.ndjson
 *     healing/          ← future Phase 5A extension
 *     recorder/         ← future
 *     execution/        ← future
 */

import * as fs   from 'fs/promises';
import * as path from 'path';
import type { ResolutionEvent } from '../data/types';

// ── TelemetrySink contract ─────────────────────────────────────────────────────
// persist() is always async — implementations may buffer, batch, or flush.
// Implementations must never throw: swallow errors and log internally.

export interface TelemetrySink {
  persist(event: ResolutionEvent): Promise<void>;
}

// ── NDJSONSink ─────────────────────────────────────────────────────────────────
// Appends one JSON line per event to date-partitioned NDJSON files.
// Files are append-only — no locking needed for single-process writes.
// Directories are created on first write (no upfront setup required).
//
// Path pattern:
//   <baseDir>/resolution/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson

export class NDJSONSink implements TelemetrySink {
  private readonly baseDir: string;

  constructor(baseDir = path.join(process.cwd(), 'data', 'telemetry')) {
    this.baseDir = baseDir;
  }

  async persist(event: ResolutionEvent): Promise<void> {
    try {
      const filePath = this._filePath(event.timestamp);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.appendFile(filePath, JSON.stringify(event) + '\n', 'utf8');
    } catch (e) {
      // Telemetry write failure must never propagate to the test runner
      console.warn('[NDJSONSink] Failed to persist event:', (e as Error).message);
    }
  }

  private _filePath(timestamp: number): string {
    const d    = new Date(timestamp);
    const yyyy = d.getUTCFullYear().toString();
    const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(d.getUTCDate()).padStart(2, '0');
    return path.join(this.baseDir, 'resolution', yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
  }

  /** Returns the path that would be written for a given timestamp — useful for tests. */
  resolveFilePath(timestamp: number): string {
    return this._filePath(timestamp);
  }
}

// ── MemorySink ─────────────────────────────────────────────────────────────────
// Accumulates events in memory. Used in unit tests and for in-process analytics.
// Never writes to disk.

export class MemorySink implements TelemetrySink {
  private readonly _events: ResolutionEvent[] = [];

  async persist(event: ResolutionEvent): Promise<void> {
    this._events.push(event);
  }

  /** All accumulated events — read-only snapshot. */
  get events(): readonly ResolutionEvent[] {
    return this._events;
  }

  /** Clears all accumulated events. */
  clear(): void {
    this._events.length = 0;
  }
}

// ── Default singleton sink ─────────────────────────────────────────────────────
// Production path. Test code should construct its own MemorySink.
export const defaultNDJSONSink = new NDJSONSink();
