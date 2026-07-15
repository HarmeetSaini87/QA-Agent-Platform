/**
 * widgetTelemetrySink.ts — W1.0: Widget Telemetry Sink Abstraction
 *
 * WidgetTelemetrySink is the persistence abstraction for Widget Intelligence
 * telemetry. It sits between WidgetClassificationEmitter and the storage backend.
 *
 * Mirrors the TelemetrySink / NDJSONSink pattern from the Resolver Platform
 * (src/utils/telemetrySink.ts) with Widget-specific storage layout.
 *
 * Sinks in W1.0:
 *   NDJSONWidgetSink  — append-only, date-partitioned NDJSON files (primary)
 *   MemoryWidgetSink  — in-memory accumulation (tests, diagnostics)
 *   NoOpWidgetSink    — discards all events (useful for disabling without unwiring)
 *   ConsoleWidgetSink — logs events as JSON to console (development / debugging)
 *
 * Storage layout (NDJSONWidgetSink):
 *   data/telemetry/
 *     widget/
 *       classification/
 *         2026/07/2026-07-11.ndjson
 *
 * ADR-002 Decision 1: Sink failures must never propagate to the recorder.
 * Every persist() implementation must swallow errors internally.
 */

import * as fs  from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import type { WidgetClassificationRecordedEvent } from './widgetClassificationEvent';

// ── WidgetTelemetrySink contract ───────────────────────────────────────────────
// persist() is always async. Implementations may buffer, batch, or flush.
// Implementations must never throw: swallow errors and log internally.

export interface WidgetTelemetrySink {
  persist(event: WidgetClassificationRecordedEvent): Promise<void>;
}

// ── NDJSONWidgetSink ───────────────────────────────────────────────────────────
// Appends one JSON line per event to date-partitioned NDJSON files.
// Files are append-only — no locking needed for single-process writes.
// Directories are created on first write (no upfront setup required).
//
// Path pattern:
//   <baseDir>/widget/classification/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson

export class NDJSONWidgetSink implements WidgetTelemetrySink {
  private readonly baseDir: string;

  constructor(baseDir = path.join(process.cwd(), 'data', 'telemetry')) {
    this.baseDir = baseDir;
  }

  async persist(event: WidgetClassificationRecordedEvent): Promise<void> {
    try {
      const filePath = this._filePath(event.timestamp);
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      // Synchronous append: eliminates async-shutdown race where the process exits
      // before the final appendFile() promise resolves. Cost is negligible per event.
      fs.appendFileSync(filePath, JSON.stringify(event) + '\n', 'utf8');
    } catch (e) {
      console.warn('[NDJSONWidgetSink] Failed to persist event:', (e as Error).message);
    }
  }

  private _filePath(timestamp: number): string {
    const d    = new Date(timestamp);
    const yyyy = d.getUTCFullYear().toString();
    const mm   = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd   = String(d.getUTCDate()).padStart(2, '0');
    return path.join(this.baseDir, 'widget', 'classification', yyyy, mm, `${yyyy}-${mm}-${dd}.ndjson`);
  }

  /** Returns the path that would be written for a given timestamp — useful for tests. */
  resolveFilePath(timestamp: number): string {
    return this._filePath(timestamp);
  }
}

// ── MemoryWidgetSink ───────────────────────────────────────────────────────────
// Accumulates events in memory. Used in unit tests and diagnostics.
// Never writes to disk.

export class MemoryWidgetSink implements WidgetTelemetrySink {
  private readonly _events: WidgetClassificationRecordedEvent[] = [];

  async persist(event: WidgetClassificationRecordedEvent): Promise<void> {
    this._events.push(event);
  }

  /** All accumulated events — read-only snapshot. */
  get events(): readonly WidgetClassificationRecordedEvent[] {
    return this._events;
  }

  /** Clears all accumulated events. */
  clear(): void {
    this._events.length = 0;
  }
}

// ── NoOpWidgetSink ─────────────────────────────────────────────────────────────
// Discards all events silently. Used to disable telemetry without unwiring
// the emitter infrastructure (e.g., during specific test scenarios).

export class NoOpWidgetSink implements WidgetTelemetrySink {
  async persist(_event: WidgetClassificationRecordedEvent): Promise<void> {
    // intentional no-op
  }
}

// ── ConsoleWidgetSink ──────────────────────────────────────────────────────────
// Logs events as formatted JSON to console.warn.
// Development and debugging only — not for production use.

export class ConsoleWidgetSink implements WidgetTelemetrySink {
  async persist(event: WidgetClassificationRecordedEvent): Promise<void> {
    console.warn('[WidgetTelemetry]', JSON.stringify(event, null, 2));
  }
}

// ── Default singleton sink ─────────────────────────────────────────────────────
// Production path. Test code should construct its own MemoryWidgetSink.
export const defaultWidgetNDJSONSink = new NDJSONWidgetSink();
