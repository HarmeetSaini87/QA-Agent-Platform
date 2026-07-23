/**
 * analyticsService.ts — Operational Platform (Bucket A, WP-O7)
 *
 * The ONLY module in WP-O7 that touches disk or reads a process counter. The
 * compute functions beside it stay pure because every impure read is here.
 *
 * DERIVED ARTIFACT LAW: read-only. This loads the NDJSON streams and rebuilds an
 * index from them; it never writes, moves or truncates anything, and it holds no
 * state between calls.
 *
 * EMPTY UNTIL DATA: a platform with no streams yet must produce a well-formed
 * zero, never an error. loadOperationalEvents() already tolerates an absent
 * directory — nothing here may reintroduce a throw on that path.
 */
import { loadOperationalEvents } from '../index/indexStore';
import { buildOperationalIndex } from '../index/indexBuilder';
import { registerDefaultExtractors } from '../index/defaultExtractors';
import { DEFAULT_OPERATIONAL_DIR } from '../operationalSink';
import { resolverSkipCount, resolverEmitCount, resolverSkipRate } from '../producers/resolverProducer';
import type { OperationalIndex } from '../index/operationalIndex';
import type { LoadOptions } from '../index/indexTypes';
import type { AnalyticsSource, ResolverProducerKpi } from './analyticsTypes';

/** An index plus the diagnostics that explain what it does NOT contain. */
export interface AnalyticsLoad {
  index:  OperationalIndex;
  source: AnalyticsSource;
}

/**
 * Load the streams and rebuild the index.
 *
 * REBUILDS PER CALL, deliberately. The Derived Artifact Law makes the index
 * rebuildable by definition, so a cache buys nothing the streams do not already
 * give — while costing invalidation, staleness, and a slow drift toward being a
 * second source of truth that outlives the data it summarises. Revisit only if W0
 * telemetry shows the read cost is real; a guess is not that evidence.
 *
 * @param baseDir defaults to the sink's own stream root, imported rather than
 *   re-declared: a reader and a writer that each spell the path themselves are
 *   one refactor away from silently disagreeing about where the data lives.
 */
export function loadAnalyticsIndex(baseDir?: string, opts: LoadOptions = {}): AnalyticsLoad {
  // Explicit registration, per defaultExtractors.ts: extractors are wired by a
  // decision, not by an import side-effect. Without this call a process that
  // never loaded the producers would resolve no secondary keys — and "no tiers"
  // is indistinguishable from "no healing events" on the wire.
  registerDefaultExtractors();

  const loaded = loadOperationalEvents(baseDir ?? DEFAULT_OPERATIONAL_DIR, opts);
  const index  = buildOperationalIndex(loaded.events);

  return {
    index,
    source: {
      // Refusals from the two different gates: the store's (unparseable lines,
      // records failing the WP-O1 contract) and the index's (duplicate eventIds).
      filesRead:          loaded.filesRead,
      malformedLines:     loaded.malformedLines,
      invalidRecords:     loaded.invalidRecords,
      duplicatesDropped:  index.stats.duplicatesDropped,
      totalEventsIndexed: index.stats.totalEvents,
    },
  };
}

/**
 * Read the resolver producer's process-local KPI counters.
 *
 * This is the impure boundary that keeps computeResolverAnalytics pure: the
 * counters are module-global and reset-on-restart, so reading them inside the
 * aggregation would tie its output to unrelated run history. `processLocal: true`
 * travels with the numbers so no dashboard can mistake them for stream facts.
 */
export function currentResolverKpi(): ResolverProducerKpi {
  return {
    skipCount:    resolverSkipCount(),
    emitCount:    resolverEmitCount(),
    skipRate:     resolverSkipRate(),
    processLocal: true,
  };
}
