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

import * as fs     from 'fs';
// OLD: fs/promises backed the async mkdir; persist() is fully synchronous now,
//      so nothing in this module awaits the filesystem.
// import * as fsp    from 'fs/promises';
import * as path   from 'path';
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
      // Fully synchronous write: persist() completes its write before it returns.
      // Each write is one JSON line (~200-500 bytes) — sync overhead is negligible.
      //
      // Both steps must be synchronous, because two observable behaviours follow
      // from ANY yield between persist() being called and the bytes landing:
      //   - Ordering: callers do not await persist(). A yield lets concurrent
      //     first writes interleave, so records land in nondeterministic order.
      //   - Durability: this sink runs in the Playwright spec process, which
      //     exits at end of run. A yield is a window in which the process can
      //     exit with the event unwritten.
      // Directory creation is not exempt: the first events of each day all race
      // on that one pending creation, which is precisely when both behaviours
      // appear. Pinned by TS-1xx/TS-2xx.
      // OLD: async mkdir let un-awaited bursts interleave and left an exit window
      //      before persistence; the sync append alone did not close either.
      // await fsp.mkdir(path.dirname(filePath), { recursive: true });
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf8');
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
