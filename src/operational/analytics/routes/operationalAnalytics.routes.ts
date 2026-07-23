/**
 * operationalAnalytics.routes.ts — Operational Platform (Bucket A, WP-O7)
 *
 * The HTTP read surface over the operational streams: healing, resolver, and the
 * cross-producer locator health view.
 *
 * NAMESPACE DECISION — `/api/operational/analytics/*`, deliberately NOT
 * `/api/analytics/*`:
 *
 *   1. `/api/analytics` is already owned by src/ui/routes/analytics.routes.ts
 *      (run/suite execution analytics), and `/api/analytics/{trends,sla,rca,
 *      graph-overlay,tenant}` by src/api-analytics (Phase E). A third owner on that
 *      prefix makes route ownership unreadable — the question "who serves this
 *      path?" stops having a findable answer.
 *   2. The Operational Platform is a separate, frozen bounded context. Its routes
 *      should say so in the URL rather than blend into the run-analytics surface.
 *   3. `GET /api/locator-health` ALREADY EXISTS as a live feature
 *      (src/ui/routes/visual.routes.ts), reading data/healing-log.ndjson +
 *      Locator.healingStats. A bare `/api/analytics/locator-health` would put
 *      nearly the same name on a different source of truth — two endpoints that
 *      sound identical and disagree is worse than no endpoint. This prefix keeps
 *      them unambiguous.
 *
 * READ-ONLY: every handler loads, aggregates and returns. Nothing here writes.
 *
 * EMPTY UNTIL DATA: absent or empty streams yield a well-formed zero result, never
 * a 500 and never null.
 */
import express, { Request, Response } from 'express';
import { requireAuth } from '../../../auth/middleware';
import { loadAnalyticsIndex, currentResolverKpi } from '../analyticsService';
import { computeHealingAnalytics } from '../healingAnalytics';
import { computeResolverAnalytics } from '../resolverAnalytics';
import { computeLocatorHealth } from '../locatorHealthAnalytics';
import { DEFAULT_LIMIT, resolveLimit } from '../analyticsShared';
import type { TimeRange } from '../../index/indexTypes';
import type { AnalyticsWindow } from '../analyticsTypes';

interface ParsedQuery {
  /** Echoed back to the caller: what was actually understood from the query. */
  window: AnalyticsWindow;
  /** null means "no range filter at all" — distinct from an infinite one. */
  range:  TimeRange | null;
  limit:  number;
}

/**
 * A bound the caller did not send, or sent unparseably, is UNBOUNDED on that side
 * — not zero. `?fromMs=banana` returning everything since epoch would be a lie
 * dressed as data; returning nothing would be worse.
 */
function parseBound(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * Clamped, not rejected: a limit is a display preference, and an out-of-range one
 * is not worth failing a read over. The ceiling exists so one query cannot ask the
 * server to serialise an unbounded list. The clamp itself lives in analyticsShared
 * so the compute functions enforce the same bounds for any future direct caller.
 */
function parseLimit(raw: unknown): number {
  if (typeof raw !== 'string') return DEFAULT_LIMIT;
  return resolveLimit(Number.parseInt(raw, 10));
}

function parseAnalyticsQuery(req: Request): ParsedQuery {
  const fromMs = parseBound(req.query.fromMs);
  const toMs   = parseBound(req.query.toMs);

  // Built only when a bound exists. Passing a full-infinite range would make the
  // store filter every event against two comparisons that cannot fail — and would
  // report "you asked for a window" when the caller asked for everything.
  //
  // The range goes through LoadOptions so the STORE filters on read. Re-filtering
  // here would be a second implementation of the half-open [from, to) contract,
  // and the two would eventually disagree at the boundary instant.
  const range: TimeRange | null =
    fromMs === null && toMs === null
      ? null
      : { fromMs: fromMs ?? Number.NEGATIVE_INFINITY, toMs: toMs ?? Number.POSITIVE_INFINITY };

  return { window: { fromMs, toMs }, range, limit: parseLimit(req.query.limit) };
}

/**
 * Why each handler catches: an analytics read must never take the server down.
 * But unlike a producer emit — which is fire-and-forget telemetry nobody is
 * waiting on, and is right to swallow — a caller ASKED for this. Swallowing the
 * failure and answering with a zeroed body would be indistinguishable from "no
 * data", which is the one confusion this whole WP exists to prevent. So: report
 * it, don't hide it.
 */
function fail(res: Response, where: string, e: unknown): void {
  const message = (e as Error)?.message ?? String(e);
  console.warn(`[operationalAnalytics] ${where} failed:`, message);
  res.status(500).json({ error: 'analytics_failed', message });
}

export function registerOperationalAnalyticsRoutes(app: express.Application): void {
  app.get('/api/operational/analytics/healing', requireAuth, (req: Request, res: Response) => {
    try {
      const { window, range, limit } = parseAnalyticsQuery(req);
      const { index, source }        = loadAnalyticsIndex(undefined, range ? { range } : {});
      const data                     = computeHealingAnalytics(index.byProducer('healing'), { limit });
      res.json({ window, source, data });
    } catch (e) {
      fail(res, 'healing', e);
    }
  });

  app.get('/api/operational/analytics/resolver', requireAuth, (req: Request, res: Response) => {
    try {
      const { window, range, limit } = parseAnalyticsQuery(req);
      const { index, source }        = loadAnalyticsIndex(undefined, range ? { range } : {});
      // The KPI is read at this boundary and injected, so the aggregation itself
      // stays pure (see resolverAnalytics.ts).
      const data = computeResolverAnalytics(index.byProducer('resolver'), currentResolverKpi(), { limit });
      res.json({ window, source, data });
    } catch (e) {
      fail(res, 'resolver', e);
    }
  });

  app.get('/api/operational/analytics/locator-health', requireAuth, (req: Request, res: Response) => {
    try {
      const { window, range, limit } = parseAnalyticsQuery(req);
      const { index, source }        = loadAnalyticsIndex(undefined, range ? { range } : {});
      // all() — not a per-producer read. Grouping across every stream is the point
      // of this view (Correlation Law).
      const data = computeLocatorHealth(index.all(), { limit });
      res.json({ window, source, data });
    } catch (e) {
      fail(res, 'locator-health', e);
    }
  });
}
