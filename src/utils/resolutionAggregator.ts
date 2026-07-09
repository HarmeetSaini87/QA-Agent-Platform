/**
 * resolutionAggregator.ts — Phase 5B: Resolution Aggregator
 *
 * The ResolutionAggregator is the I/O boundary of the Intelligence Platform.
 * It reads persisted ResolutionEvents from NDJSON files and produces an
 * AggregateStats snapshot — a lossless OLAP cube that preserves all dimensions
 * so the MetricsEngine can derive any metric without a second read pass.
 *
 * Architecture invariants:
 *   - ResolutionAggregator is the ONLY component in the Intelligence Platform
 *     that reads from the filesystem.
 *   - It never computes rates, percentiles, or derived metrics. That is the
 *     MetricsEngine's sole responsibility.
 *   - AggregateStats is immutable after construction. Nothing downstream
 *     should mutate it.
 *
 * Filesystem boundary:
 *   NDJSON files (data/telemetry/resolution/…)
 *       ↓  [only this file crosses the boundary]
 *   AggregateStats
 *       ↓  [pure computation from here on]
 *   MetricsEngine → ObservationEngine → RecommendationEngine
 */

import * as fs   from 'fs/promises';
import * as path from 'path';
import type { ResolutionEvent, AggregateStats, AggregateOptions } from '../data/types';
import       { METRICS_SCHEMA_VERSION }                            from '../data/types';

// ── aggregate() ───────────────────────────────────────────────────────────────
// Public API. Reads all matching NDJSON files and merges them into a single
// AggregateStats. Returns an empty-but-valid stats object when no files match.

export async function aggregate(opts: AggregateOptions = {}): Promise<AggregateStats> {
  const baseDir = opts.baseDir ?? path.join(process.cwd(), 'data', 'telemetry');
  const events  = await _loadEvents(baseDir, opts);
  return _buildStats(events);
}

// ── File loading ───────────────────────────────────────────────────────────────

async function _loadEvents(baseDir: string, opts: AggregateOptions): Promise<ResolutionEvent[]> {
  const resolutionDir = path.join(baseDir, 'resolution');

  let files: string[];
  try {
    files = await _collectNdjsonFiles(resolutionDir, opts.timeWindow);
  } catch {
    // Directory doesn't exist yet — no telemetry recorded
    return [];
  }

  const events: ResolutionEvent[] = [];
  for (const file of files) {
    const fileEvents = await _parseNdjsonFile(file);
    for (const ev of fileEvents) {
      if (_matchesFilters(ev, opts)) {
        events.push(ev);
      }
    }
  }
  return events;
}

async function _collectNdjsonFiles(
  resolutionDir: string,
  timeWindow?: { start: number; end: number },
): Promise<string[]> {
  const files: string[] = [];

  const years = await fs.readdir(resolutionDir);
  for (const year of years) {
    const yearPath = path.join(resolutionDir, year);
    const months   = await fs.readdir(yearPath).catch(() => [] as string[]);
    for (const month of months) {
      const monthPath = path.join(yearPath, month);
      const entries   = await fs.readdir(monthPath).catch(() => [] as string[]);
      for (const entry of entries) {
        if (!entry.endsWith('.ndjson')) continue;
        if (timeWindow && !_fileInWindow(entry, Number(year), Number(month), timeWindow)) continue;
        files.push(path.join(monthPath, entry));
      }
    }
  }
  return files;
}

// Prune entire files whose date-range cannot overlap the requested window.
// The date encoded in the filename is UTC. We allow a ±1 day margin because
// a file named 2026-07-08 contains events from that UTC calendar day only.
function _fileInWindow(
  filename: string,
  year: number,
  month: number,
  window: { start: number; end: number },
): boolean {
  const match = filename.match(/^(\d{4})-(\d{2})-(\d{2})\.ndjson$/);
  if (!match) return true; // unknown naming convention — don't prune
  const fileDay   = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const dayEndMs  = fileDay + 86_400_000;
  return fileDay < window.end && dayEndMs > window.start;
}

async function _parseNdjsonFile(filePath: string): Promise<ResolutionEvent[]> {
  try {
    const text  = await fs.readFile(filePath, 'utf8');
    const lines = text.split('\n').filter(l => l.trim().length > 0);
    const events: ResolutionEvent[] = [];
    for (const line of lines) {
      try {
        events.push(JSON.parse(line) as ResolutionEvent);
      } catch {
        // Skip malformed lines — append-only files can have partial writes on crash
      }
    }
    return events;
  } catch {
    return [];
  }
}

function _matchesFilters(ev: ResolutionEvent, opts: AggregateOptions): boolean {
  const f = opts.filters;
  if (!f) return true;
  if (f.sessionId             && ev.sessionId             !== f.sessionId)             return false;
  if (f.executionId           && ev.executionId           !== f.executionId)           return false;
  if (f.pageKey               && ev.pageKey               !== f.pageKey)               return false;
  if (f.resolverVersion       && ev.resolverVersion       !== f.resolverVersion)       return false;
  if (f.decisionPolicyVersion && ev.decisionPolicyVersion !== f.decisionPolicyVersion) return false;
  if (f.scorePolicyVersion    && ev.scorePolicyVersion    !== f.scorePolicyVersion)    return false;
  if (opts.timeWindow) {
    if (ev.timestamp < opts.timeWindow.start || ev.timestamp > opts.timeWindow.end) return false;
  }
  return true;
}

// ── Stats construction ─────────────────────────────────────────────────────────
// Pure aggregation — no rates, no percentiles, no interpretation.

function _buildStats(events: ResolutionEvent[]): AggregateStats {
  const stats: AggregateStats = {
    metricsSchemaVersion:            METRICS_SCHEMA_VERSION,
    windowStart:                     Infinity,
    windowEnd:                       -Infinity,
    totalEvents:                     0,
    decisionCounts:                  {},
    sourceCounts:                    {},
    recoveryCounts:                  {},
    pageKeyCounts:                   {},
    candidateCountSum:               0,
    providerContributionTotals:      {},
    providerContributionFrequencies: {},
    stageDurationSamples:            {},
  };

  let shadowTotal = 0;
  let shadowAgree = 0;

  for (const ev of events) {
    stats.totalEvents++;

    if (ev.timestamp < stats.windowStart) stats.windowStart = ev.timestamp;
    if (ev.timestamp > stats.windowEnd)   stats.windowEnd   = ev.timestamp;

    _inc(stats.decisionCounts,  ev.decision);
    _inc(stats.sourceCounts,    ev.winnerSource   ?? 'unknown');
    _inc(stats.recoveryCounts,  ev.recoveryStrategy ?? 'none');
    _inc(stats.pageKeyCounts,   ev.pageKey        ?? 'unknown');

    stats.candidateCountSum += ev.candidateCount;

    // durationMs is always from the coordinator perspective (full pipeline).
    _push(stats.stageDurationSamples, 'total', ev.durationMs);

    // Provider contributions — lossless per-provider accumulation
    if (ev.providerContributions) {
      for (const contrib of ev.providerContributions) {
        _incBy(stats.providerContributionTotals,      contrib.provider, contrib.contribution);
        _inc  (stats.providerContributionFrequencies, contrib.provider);
      }
    }

    // Shadow Mode — accumulate Prediction Agreement counters
    if (ev.shadowComparison) {
      shadowTotal++;
      if (ev.shadowComparison.selectorMatch) shadowAgree++;
    }
  }

  // Guard: if no events, set window to 0
  if (stats.totalEvents === 0) {
    stats.windowStart = 0;
    stats.windowEnd   = 0;
  }

  // Populate shadowStats only when shadow events were present
  if (shadowTotal > 0) {
    stats.shadowStats = {
      totalShadowEvents: shadowTotal,
      agreementCount:    shadowAgree,
      disagreementCount: shadowTotal - shadowAgree,
    };
  }

  return stats;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function _inc(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function _incBy(record: Record<string, number>, key: string, by: number): void {
  record[key] = (record[key] ?? 0) + by;
}

function _push(record: Record<string, number[]>, key: string, value: number): void {
  if (!record[key]) record[key] = [];
  record[key].push(value);
}
