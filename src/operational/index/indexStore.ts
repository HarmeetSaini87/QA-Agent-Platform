/**
 * indexStore.ts — Operational Platform (Bucket A, WP-O6)
 *
 * Reads operational envelopes off the NDJSON streams. READ-ONLY: this module
 * opens files and never writes, moves, truncates or compacts them. The streams
 * are append-only and authoritative (Derived Artifact Law) — the index is what
 * gets rebuilt, never the data.
 *
 * Layout read (written by NDJSONOperationalSink):
 *   <baseDir>/<producer>/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson
 */
import * as fs   from 'fs';
import * as path from 'path';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';
import type { OperationalProducer } from '../types/operationalEnvelope';
import type { IndexedEvent, LoadOptions, LoadResult } from './indexTypes';

const ALL_PRODUCERS: readonly OperationalProducer[] = ['healing', 'resolver', 'widget'];

/** Every .ndjson under <baseDir>/<producer>, sorted for deterministic reads. */
function streamFiles(baseDir: string, producer: OperationalProducer): string[] {
  const root = path.join(baseDir, producer);
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && entry.name.endsWith('.ndjson')) out.push(p);
    }
  };
  try { walk(root); } catch { /* unreadable tree — treated as empty, never fatal */ }
  return out;
}

/**
 * Load envelopes from the streams.
 *
 * Malformed lines and invalid records are COUNTED and skipped, never thrown. A
 * partially-written final line is normal for an append-only log that a process
 * exited mid-write; one bad line must not deny every good one.
 */
export function loadOperationalEvents(baseDir: string, opts: LoadOptions = {}): LoadResult {
  const producers = opts.producers ?? ALL_PRODUCERS;
  const events: IndexedEvent[] = [];
  let malformedLines = 0;
  let invalidRecords = 0;
  let filesRead      = 0;

  for (const producer of producers) {
    for (const file of streamFiles(baseDir, producer)) {
      let raw: string;
      try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
      filesRead++;

      for (const line of raw.split('\n')) {
        if (line.trim() === '') continue;

        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { malformedLines++; continue; }

        if (!validateOperationalEnvelope(parsed).valid) { invalidRecords++; continue; }
        const e = parsed as IndexedEvent;

        // Range filters on occurredAt — the same key the streams partition on, so
        // a range query never has to reason about when a record was flushed.
        if (opts.range && (e.occurredAt < opts.range.fromMs || e.occurredAt >= opts.range.toMs)) continue;

        events.push(e);
      }
    }
  }

  return { events, malformedLines, invalidRecords, filesRead };
}

/** Which producer streams exist on disk (a stream with no events yet has no dir). */
export function availableProducers(baseDir: string): OperationalProducer[] {
  return ALL_PRODUCERS.filter(p => fs.existsSync(path.join(baseDir, p)));
}
