/**
 * resolutionCoordinator.ts — Phase 4: Resolution Coordinator
 *
 * The ResolutionCoordinator owns the complete element resolution lifecycle.
 * It exposes two public methods:
 *
 *   resolveElement() — returns a Playwright Locator for execution.
 *   evaluateElement() — runs the full resolver pipeline but returns no Locator.
 *                       Used in Shadow Mode to produce telemetry without execution risk.
 *
 * Both methods share identical internal pipeline (3A → 3B → 3C → Recovery).
 * The mode controls what happens with the result, not how the result is computed.
 *
 * Architecture invariant (CLAUDE.md Law 5 extension):
 *   ResolutionCoordinator ORCHESTRATES ONLY. It never performs resolution logic.
 *   It does not generate candidates, score evidence, make decisions, or heal.
 *   It only routes between those components and assembles the final result.
 *
 * Pipeline per mode:
 *   Legacy   → raw page.locator(); resolver never runs.
 *   Shadow   → legacy locator executes; resolver runs evaluateElement() in parallel;
 *              shadowComparison telemetry emitted. No execution risk.
 *   Resolver → resolver controls execution; legacy locator not used.
 *
 * Playwright is only referenced here and in RecoveryStrategies.
 * All pure pipeline stages (Phase 3A/B/C) remain browser-free and testable.
 */

import type { Page, Locator as PlaywrightLocator } from 'playwright';
import type { ResolutionTelemetry }                from '../data/types';
import       { DefaultDecisionPolicy }             from './decisionEngine';
import       { DefaultScorePolicy }                from './evidenceEvaluator';
import       { DefaultFeatureFlags }               from '../data/types';
import       { collectCandidates }                 from './candidateCollector';
import       { evaluateEvidence }                  from './evidenceEvaluator';
import       { decide }                            from './decisionEngine';
import       { RECOVERY_STRATEGIES }               from './recoveryStrategies';
import type  { CoordinatorContext }                from './recoveryStrategies';

// ── Re-export CoordinatorContext for consumer convenience ─────────────────────
export type { CoordinatorContext };

// ── ResolutionResult ───────────────────────────────────────────────────────────
// The coordinator's rich result — wraps the Decision Engine's DecisionResult
// with a ready-to-use Playwright Locator, telemetry, and recovery metadata.
// Consumers call result.locator.click() — they never know how it was found.

export interface ResolutionResult {
  /** Outcome code — for diagnostics. RESOLVED means locator is present. */
  status:             string;
  /** Ready-to-use Playwright Locator. Present when status starts with 'RESOLVED'. */
  locator?:           PlaywrightLocator;
  /** Telemetry record — always present (populated even on failure paths). */
  telemetry:          ResolutionTelemetry;
  /** Name of the RecoveryStrategy that fired, or null for direct resolution. */
  recoveryStrategy?:  string;
  /** Human-readable explanation from the Decision Engine or Recovery Strategy. */
  explanation:        string;
}

// ── Default policy ─────────────────────────────────────────────────────────────

export const DefaultResolutionPolicy = {
  decision:     DefaultDecisionPolicy,
  score:        DefaultScorePolicy,
  featureFlags: DefaultFeatureFlags,
};

// ── Telemetry emitter ──────────────────────────────────────────────────────────
// Default: logs to console. Replace with a DB-backed emitter for production.

export interface TelemetryEmitter {
  emit(telemetry: ResolutionTelemetry): void;
}

const ConsoleTelemetryEmitter: TelemetryEmitter = {
  emit(t) {
    if (process.env['NODE_ENV'] !== 'test') {
      console.debug(
        `[Resolver] ${t.status} | step=${t.stepId} | source=${t.winnerSource ?? '-'} ` +
        `| score=${t.score ?? '-'} | stage=${t.pipelineStage} | ${t.durationMs}ms`,
      );
    }
  },
};

// ── ResolutionCoordinator ──────────────────────────────────────────────────────

export class ResolutionCoordinator {
  private readonly emitter: TelemetryEmitter;

  constructor(emitter: TelemetryEmitter = ConsoleTelemetryEmitter) {
    this.emitter = emitter;
  }

  /**
   * resolveElement() — controls execution.
   *
   * Behaviour depends on featureFlags.mode:
   *   Legacy   → return raw page.locator() immediately; resolver never runs.
   *   Shadow   → legacy locator executes; resolver runs evaluateElement() in
   *              parallel; telemetry carries shadowComparison for qualification.
   *   Resolver → resolver controls execution; legacy locator not used.
   *
   * On success, result.locator is a Playwright Locator ready for interaction.
   * On failure, result.locator is undefined and result.status explains why.
   *
   *   const result = await coordinator.resolveElement(ctx);
   *   if (!result.locator) throw new Error(`Cannot resolve: ${result.explanation}`);
   *   await result.locator.click();
   */
  async resolveElement(ctx: CoordinatorContext): Promise<ResolutionResult> {
    const t0 = Date.now();
    const { step, locatorRecord, policy } = ctx;
    const { featureFlags } = policy;

    // ── Legacy mode ──────────────────────────────────────────────────────────
    if (featureFlags.mode === 'Legacy') {
      const locator = ctx.page.locator(locatorRecord.selector);
      const telemetry = this._telemetry({
        stepId:                step.id,
        locatorId:             locatorRecord.id,
        pageKey:               locatorRecord.pageKey ?? null,
        status:                'RESOLVED_LEGACY',
        winnerSelector:        locatorRecord.selector,
        winnerSource:          'CSS',
        score:                 null,
        ambiguityGap:          null,
        candidateCount:        0,
        recoveryUsed:          null,
        pipelineStage:         'LegacyPath',
        durationMs:            Date.now() - t0,
        providerContributions: null,
        shadowComparison:      null,
      }, featureFlags.telemetryEnabled);

      return { status: 'RESOLVED_LEGACY', locator, telemetry,
               explanation: `Legacy path: returned raw page.locator("${locatorRecord.selector}")` };
    }

    // ── Shadow mode ──────────────────────────────────────────────────────────
    // Legacy locator is authoritative (controls execution).
    // Resolver runs evaluateElement() in parallel — telemetry only, no risk.
    if (featureFlags.mode === 'Shadow') {
      const legacyLocator = ctx.page.locator(locatorRecord.selector);

      // Run full resolver pipeline — fire-and-forget errors so they never
      // affect execution. evaluateElement() is the same internal pipeline as
      // Resolver mode; only the output differs.
      const resolverResult = await this.evaluateElement(ctx).catch(() => null);
      const predictedSelector = resolverResult?.telemetry?.winnerSelector ?? null;

      const telemetry = this._telemetry({
        stepId:                step.id,
        locatorId:             locatorRecord.id,
        pageKey:               locatorRecord.pageKey ?? null,
        status:                'RESOLVED_LEGACY',
        winnerSelector:        locatorRecord.selector,
        winnerSource:          'CSS',
        score:                 null,
        ambiguityGap:          null,
        candidateCount:        resolverResult?.telemetry.candidateCount ?? 0,
        recoveryUsed:          null,
        pipelineStage:         'ShadowMode',
        durationMs:            Date.now() - t0,
        providerContributions: null,
        shadowComparison: {
          legacySelector:    locatorRecord.selector,
          predictedSelector,
          selectorMatch:     predictedSelector === locatorRecord.selector,
        },
      }, featureFlags.telemetryEnabled);

      return { status: 'RESOLVED_LEGACY', locator: legacyLocator, telemetry,
               explanation: `Shadow mode: legacy locator executed; resolver predicted "${predictedSelector ?? 'none'}"` };
    }

    // ── Resolver mode ─────────────────────────────────────────────────────────
    return this._runResolverPipeline(ctx, t0);
  }

  /**
   * evaluateElement() — runs the full resolver pipeline without returning a Locator.
   *
   * Used internally by Shadow Mode, and externally for dry-run analysis.
   * Identical pipeline to Resolver mode — same candidates, same scoring, same
   * decision engine. The only difference is that no Playwright Locator is created.
   *
   * Result.locator is always undefined. Result.telemetry carries the full decision
   * record, including winnerSelector (the selector the resolver would have chosen).
   */
  async evaluateElement(ctx: CoordinatorContext): Promise<ResolutionResult> {
    return this._runResolverPipeline(ctx, Date.now(), /* noLocator= */ true);
  }

  // ── Shared resolution pipeline (3A → 3B → 3C → Recovery) ─────────────────

  private async _runResolverPipeline(
    ctx: CoordinatorContext,
    t0: number,
    noLocator = false,
  ): Promise<ResolutionResult> {
    const { step, locatorRecord, policy } = ctx;
    const { featureFlags } = policy;

    const candidateCtx = {
      primarySelector: locatorRecord.selector,
      selectorType:    locatorRecord.selectorType,
      signals:         locatorRecord.signals ?? null,
      pageKey:         locatorRecord.pageKey ?? null,
      eventType:       step.keyword,
    };

    // Phase 3A
    const { candidates } = collectCandidates(candidateCtx);
    // Phase 3B
    const { candidates: scored } = evaluateEvidence(candidates, candidateCtx, policy.score);
    // Phase 3C
    const decision = decide(scored, policy.decision);

    if (decision.status === 'RESOLVED' && decision.winner) {
      const winner  = decision.winner;
      const locator = noLocator ? undefined : ctx.page.locator(winner.selector);
      const telemetry = this._telemetry({
        stepId:                step.id,
        locatorId:             locatorRecord.id,
        pageKey:               locatorRecord.pageKey ?? null,
        status:                'RESOLVED',
        winnerSelector:        winner.selector,
        winnerSource:          winner.source,
        score:                 winner.score ?? null,
        ambiguityGap:          decision.meta.scoreSeparation,
        candidateCount:        scored.length,
        recoveryUsed:          null,
        pipelineStage:         'Decision',
        durationMs:            Date.now() - t0,
        providerContributions: winner.evidence ?? null,
        shadowComparison:      null,
      }, featureFlags.telemetryEnabled);

      return { status: 'RESOLVED', locator, telemetry, explanation: decision.explanation };
    }

    // Recovery Strategies
    if (featureFlags.recoveryEnabled && !noLocator) {
      const applicable = RECOVERY_STRATEGIES
        .filter(s => s.canHandle(decision, ctx))
        .sort((a, b) => b.priority - a.priority);

      for (const strategy of applicable) {
        let recovered;
        try {
          recovered = await strategy.recover(decision, ctx);
        } catch (e) {
          recovered = { recovered: false, strategy: strategy.name,
                        explanation: `${strategy.name} threw: ${(e as Error).message}` };
        }

        if (recovered.recovered && recovered.locator) {
          const telemetry = this._telemetry({
            stepId:                step.id,
            locatorId:             locatorRecord.id,
            pageKey:               locatorRecord.pageKey ?? null,
            status:                `RESOLVED_VIA_${strategy.name.toUpperCase()}`,
            winnerSelector:        null,
            winnerSource:          strategy.name,
            score:                 null,
            ambiguityGap:          decision.meta.scoreSeparation,
            candidateCount:        scored.length,
            recoveryUsed:          strategy.name,
            pipelineStage:         strategy.name,
            durationMs:            Date.now() - t0,
            providerContributions: null,
            shadowComparison:      null,
          }, featureFlags.telemetryEnabled);

          return { status: `RESOLVED_VIA_${strategy.name.toUpperCase()}`,
                   locator: recovered.locator, telemetry,
                   recoveryStrategy: strategy.name, explanation: recovered.explanation };
        }
      }
    }

    // All strategies exhausted
    const finalStatus = `FAILED_${decision.status}`;
    const telemetry = this._telemetry({
      stepId:                step.id,
      locatorId:             locatorRecord.id,
      pageKey:               locatorRecord.pageKey ?? null,
      status:                finalStatus,
      winnerSelector:        null,
      winnerSource:          null,
      score:                 null,
      ambiguityGap:          decision.meta.scoreSeparation,
      candidateCount:        scored.length,
      recoveryUsed:          null,
      pipelineStage:         'Exhausted',
      durationMs:            Date.now() - t0,
      providerContributions: null,
      shadowComparison:      null,
    }, featureFlags.telemetryEnabled);

    return { status: finalStatus, telemetry, explanation: decision.explanation };
  }

  private _telemetry(t: ResolutionTelemetry, emit: boolean): ResolutionTelemetry {
    if (emit) this.emitter.emit(t);
    return t;
  }
}

// ── Singleton convenience export ───────────────────────────────────────────────
// Test files and one-off callers can use this directly.
// Production runners should construct their own instance with a custom emitter.
export const defaultCoordinator = new ResolutionCoordinator();
