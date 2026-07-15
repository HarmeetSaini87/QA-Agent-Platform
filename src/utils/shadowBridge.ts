/**
 * ShadowBridge — P0 Integration adapter between test execution and the Resolution Platform.
 *
 * This is a temporary enablement adapter, not the final execution runtime described in ADR-006.
 * Its purpose is to wire Shadow Mode telemetry into test execution with zero impact on test
 * outcomes, while keeping generated specs free of any resolver or mode logic.
 *
 * Architecture:
 *   Generated Spec
 *       │ calls shadowBridge.evaluate(...) — synchronous, no-op return
 *       ▼
 *   ShadowBridge (this file)
 *       │ fire-and-forget in Shadow mode, immediate no-op in Legacy
 *       ▼
 *   ResolutionCoordinator → PersistingTelemetryEmitter → NDJSONSink
 *
 * When ADR-006 is implemented post-qualification, this bridge is replaced by the
 * ExecutionRuntime. The spec call site barely changes because it already calls an abstraction.
 *
 * Invariants:
 *   - evaluate() is always synchronous (never async, never awaited by caller)
 *   - Legacy mode: returns immediately, zero overhead
 *   - Shadow mode: starts async work, swallows all errors, never throws
 *   - Coordinator and emitter are lazily constructed on first Shadow call only
 *   - Never imports Playwright types directly (page typed as unknown)
 */

import type { Locator as LocatorRecord } from '../data/types';
import { readAll, LOCATORS }              from '../data/store';
import { ResolutionCoordinator, DefaultResolutionPolicy } from './resolutionCoordinator';
import { PersistingTelemetryEmitter }     from './persistingTelemetryEmitter';

// ── Lazy singleton state ───────────────────────────────────────────────────────
let _coordinator: ResolutionCoordinator | null = null;

function _getCoordinator(): ResolutionCoordinator {
  if (!_coordinator) {
    const emitter = new PersistingTelemetryEmitter({
      sessionId:   process.env.SCRIPTOR_RUN_ID ?? 'shadow-bridge',
      executionId: process.env.SCRIPTOR_RUN_ID ?? undefined,
    });
    _coordinator = new ResolutionCoordinator(emitter);
  }
  return _coordinator;
}

// ── Public API ─────────────────────────────────────────────────────────────────

export interface BridgeEvalParams {
  /** Locator record ID — used to look up stored signals */
  locatorId: string;
  /** Primary selector string (as recorded) */
  selector:  string;
  /** Playwright selector type (css, testid, role, etc.) */
  selectorType: string;
  /** Keyword being executed (CLICK, FILL, SELECT, etc.) — for telemetry context */
  keyword:   string;
  /** Playwright Page object — required for CoordinatorContext */
  page:      unknown;
}

/**
 * evaluate — the only function generated specs call.
 *
 * Synchronous. Never throws. Never awaited.
 * In Legacy mode: returns immediately.
 * In Shadow mode: fires the resolver pipeline asynchronously alongside test execution.
 */
export function evaluate(params: BridgeEvalParams): void {
  const mode = process.env.RESOLVER_MODE ?? 'Legacy';
  if (mode !== 'Shadow') return;

  const { locatorId, selector, selectorType, keyword, page } = params;

  const allLocators = readAll<LocatorRecord>(LOCATORS);
  const locRecord   = allLocators.find(l => l.id === locatorId);

  // No signals → can't produce meaningful telemetry, skip silently
  if (!locRecord?.signals) return;

  const step = {
    id:       `bridge-${locatorId}`,
    keyword,
    locator:  selector,
    locatorId,
    locatorType: selectorType,
    value:    '',
    order:    0,
  } as any;

  const ctx = {
    page:          page as any,  // Playwright Page — typed as any here to avoid importing PW types into bridge
    step,
    locatorRecord: locRecord,
    policy:        DefaultResolutionPolicy,
  };

  // Fire-and-forget: errors swallowed, zero impact on test execution
  _getCoordinator().evaluateElement(ctx).catch(() => {});
}
