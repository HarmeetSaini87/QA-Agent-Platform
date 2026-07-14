/**
 * recoveryStrategies.ts — Phase 4: Recovery Strategy Registry
 *
 * Recovery Strategies are pluggable handlers invoked by the ResolutionCoordinator
 * when the Decision Engine returns a non-RESOLVED outcome (AMBIGUOUS, NOT_FOUND,
 * NEEDS_HEALING). Each strategy implements the same interface so new recovery
 * mechanisms can be added without touching the coordinator.
 *
 * Architecture Laws:
 *   Law 6 — Healing is the last resort (one plugin here, not the only fallback).
 *   Law 7 — Each strategy is isolated (try/catch; failure never stops the chain).
 *
 * Strategies in Phase 4:
 *   RetryStrategy  — wait for DOM to stabilise, re-run the full 3-phase pipeline
 *   HealingStrategy — run existing T3 DOM-similarity scoring against live page
 *
 * Strategies added in Phase 1c WP-8:
 *   FrameStrategy — frame-scoped T3 healing when the step/locator carries a frame context
 *
 * Deferred (future phases):
 *   VisibilityStrategy, ScrollStrategy — execution-environment concerns
 *   LLMStrategy — Phase 7 T4-LLM healing
 *
 * Coordinator picks strategies via canHandle(), ordered by applicability.
 * Priority is only a tie-breaker when two strategies both canHandle().
 */

import type { Page, Locator as PlaywrightLocator } from 'playwright';
import type { DecisionResult }                      from './decisionEngine';
import type { ResolverContext as CandidateContext } from './candidateCollector';
import       { collectCandidates }                  from './candidateCollector';
import       { evaluateEvidence }                   from './evidenceEvaluator';
import       { decide }                             from './decisionEngine';
import       { scoreCandidates, T3_AUTO_THRESHOLD, ELEMENT_CLASSIFY_FN, canonicalizeFrameChain } from './healingEngine';
import type { Locator as LocatorRecord }            from '../data/types';

// ── CoordinatorContext ─────────────────────────────────────────────────────────
// The full context bag passed to the ResolutionCoordinator and all strategies.
// Contains the Playwright Page (only this layer touches it), the step being
// executed, the stored locator record, and the composed ResolutionPolicy.

import type { ResolutionPolicy } from '../data/types';
import type { ScriptStep }                            from '../data/types';

export interface CoordinatorContext {
  page:          Page;
  step:          ScriptStep;
  locatorRecord: LocatorRecord;
  policy:        ResolutionPolicy;
}

// ── RecoveryResult ─────────────────────────────────────────────────────────────
// Returned by every recovery strategy. `recovered: false` means "I couldn't
// help" — the coordinator moves to the next strategy in the registry.

export interface RecoveryResult {
  /** Whether this strategy successfully produced a usable locator */
  recovered:   boolean;
  /** Present when recovered === true */
  locator?:    PlaywrightLocator;
  /** Name of the strategy that produced this result */
  strategy:    string;
  /** Human-readable explanation — feeds telemetry and healing proposals */
  explanation: string;
}

// ── RecoveryStrategy contract ──────────────────────────────────────────────────
// canHandle() is called first — strategies self-report applicability.
// recover()   is called only when canHandle() returns true.
// priority    breaks ties when multiple strategies canHandle() the same outcome.

export interface RecoveryStrategy {
  name:     string;
  priority: number;
  canHandle(decision: DecisionResult, ctx: CoordinatorContext): boolean;
  recover(decision: DecisionResult, ctx: CoordinatorContext): Promise<RecoveryResult>;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function buildCandidateContext(ctx: CoordinatorContext): CandidateContext {
  const loc = ctx.locatorRecord;
  return {
    primarySelector: loc.selector,
    selectorType:    loc.selectorType,
    signals:         loc.signals ?? null,
    pageKey:         loc.pageKey ?? null,
    eventType:       ctx.step.keyword,
  };
}

// ── PipelineRetryStrategy ─────────────────────────────────────────────────────
// NOT a simple retry. Waits for DOM to stabilise (animations, lazy-loaded
// content, Angular digest cycles), then rebuilds the candidate set, re-scores
// evidence, and re-applies the Decision Policy. This is a full re-evaluation,
// not a repeat of the same inputs — the DOM state may have changed.
// Useful for AMBIGUOUS outcomes where two candidates compete during a transition.

const PipelineRetryStrategy: RecoveryStrategy = {
  name:     'PipelineRetryStrategy',
  priority: 100,
  canHandle(decision) {
    // Retry is meaningful when candidates existed but didn't produce a clear winner
    return decision.status === 'AMBIGUOUS' || decision.status === 'NEEDS_HEALING';
  },
  async recover(decision, ctx) {
    const RETRY_WAIT_MS = 600;

    await ctx.page.waitForTimeout(RETRY_WAIT_MS);

    const candidateCtx = buildCandidateContext(ctx);
    const { candidates } = collectCandidates(candidateCtx);
    const { candidates: scored } = evaluateEvidence(candidates, candidateCtx, ctx.policy.score);
    const retryDecision = decide(scored, ctx.policy.decision, 'DefaultDecisionPolicy[Retry]');

    if (retryDecision.status === 'RESOLVED' && retryDecision.winner) {
      return {
        recovered:   true,
        locator:     ctx.page.locator(retryDecision.winner.selector),
        strategy:    PipelineRetryStrategy.name,
        explanation: `Re-evaluation after ${RETRY_WAIT_MS}ms DOM wait resolved to ` +
                     `"${retryDecision.winner.selector}" ` +
                     `(score ${retryDecision.winner.score}, was ${decision.status} before wait). ` +
                     retryDecision.explanation,
      };
    }

    return {
      recovered:   false,
      strategy:    PipelineRetryStrategy.name,
      explanation: `Re-evaluation after ${RETRY_WAIT_MS}ms DOM wait did not improve outcome. ` +
                   `Still ${retryDecision.status} — ${retryDecision.explanation}`,
    };
  },
};

// ── HealingStrategy ────────────────────────────────────────────────────────────
// Wraps the existing T3 DOM-similarity healing engine (healingEngine.ts).
// Collects all visible DOM candidates via page.evaluate(), scores each
// against the stored HealingProfile, and returns the best match if it
// meets the T3_AUTO_THRESHOLD (75 normalised).

const DOM_SCAN_SCRIPT = `
(function() {
  ${ELEMENT_CLASSIFY_FN}

  var candidates = [];
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    var style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    var rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;

    var classes = [];
    if (el.classList) {
      for (var j = 0; j < el.classList.length; j++) classes.push(el.classList[j]);
    }

    var depth = 0;
    var p = el;
    while (p.parentElement) { depth++; p = p.parentElement; }

    var siblings = el.parentElement ? el.parentElement.children : [];
    var sibIdx = 0;
    for (var k = 0; k < siblings.length; k++) {
      if (siblings[k] === el) { sibIdx = k; break; }
    }

    var cssPath = (function(e) {
      var path = [];
      while (e && e.nodeType === 1) {
        var sel = e.tagName.toLowerCase();
        if (e.id) { sel += '#' + e.id; path.unshift(sel); break; }
        var sib = e.parentNode ? e.parentNode.children : [];
        var idx = 1;
        for (var m = 0; m < sib.length; m++) {
          if (sib[m] === e) { break; }               // keep accumulated same-tag count
          if (sib[m].tagName === e.tagName) idx++;   // only count same-tag predecessors
        }
        sel += ':nth-of-type(' + idx + ')';
        path.unshift(sel);
        e = e.parentNode;
      }
      return path.join(' > ');
    })(el);

    var ic = clsOf(el);
    if (!ic.length) continue; // skip non-interactive

    candidates.push({
      tag:          el.tagName.toLowerCase(),
      id:           el.id || null,
      testId:       el.getAttribute('data-testid') || el.getAttribute('data-test-id') || null,
      ariaLabel:    el.getAttribute('aria-label') || null,
      role:         el.getAttribute('role') || null,
      text:         (el.innerText || el.textContent || '').trim().slice(0, 200) || null,
      classes:      classes,
      placeholder:  el.getAttribute('placeholder') || null,
      name:         el.getAttribute('name') || null,
      parentTag:    el.parentElement ? el.parentElement.tagName.toLowerCase() : null,
      parentId:     el.parentElement ? (el.parentElement.id || null) : null,
      parentClass:  el.parentElement && el.parentElement.classList.length
                    ? el.parentElement.classList[0] : null,
      domDepth:     depth,
      siblingIndex: sibIdx,
      cssSelector:  cssPath,
      interactionClasses: ic,
    });
  }
  return candidates;
})()
`;

const HealingStrategy: RecoveryStrategy = {
  name:     'HealingStrategy',
  priority: 80,
  canHandle(_decision, ctx) {
    // Can heal only when a HealingProfile was recorded
    return !!ctx.locatorRecord.healingProfile;
  },
  async recover(_decision, ctx) {
    const profile = ctx.locatorRecord.healingProfile!;

    let domCandidates: import('./healingEngine').DomCandidate[];
    try {
      domCandidates = await ctx.page.evaluate(DOM_SCAN_SCRIPT) as import('./healingEngine').DomCandidate[];
    } catch (e) {
      return {
        recovered:   false,
        strategy:    HealingStrategy.name,
        explanation: `DOM scan failed: ${(e as Error).message}`,
      };
    }

    const scored = scoreCandidates(profile, domCandidates, ctx.step.keyword);
    const best   = scored[0];

    if (!best || best.score < T3_AUTO_THRESHOLD) {
      const topScore = best?.score ?? 0;
      return {
        recovered:   false,
        strategy:    HealingStrategy.name,
        explanation: `T3 best candidate scored ${topScore} (below threshold ${T3_AUTO_THRESHOLD}). ` +
                     `${scored.length} DOM candidates evaluated.`,
      };
    }

    return {
      recovered:   true,
      locator:     ctx.page.locator(best.bestSelector),
      strategy:    HealingStrategy.name,
      explanation: `T3 healed to "${best.bestSelector}" (type ${best.bestType}, score ${best.score}). ` +
                   `Evaluated ${scored.length} DOM candidates.`,
    };
  },
};

// ── FrameStrategy (Phase 1c WP-8) ───────────────────────────────────────────────
// Single responsibility: run T3 healing INSIDE the step's iframe when a frame
// context exists. It is HealingStrategy scoped to a frame — same scanner
// (DOM_SCAN_SCRIPT), same scoreCandidates, same threshold — differing only in
// WHERE it scans and that it returns a frame-scoped locator.
//
// Orchestration constraints (frozen WP-8):
//   - Delegates: reuses DOM_SCAN_SCRIPT (scan), scoreCandidates (scoring),
//     canonicalizeFrameChain (chain construction), Playwright frameLocator (locator gen).
//   - Zero new heuristics: consumes the recorded frameChain only — no frame guessing,
//     fuzzy matching, or confidence bonuses (scoring is byte-identical to HealingStrategy).
//   - Failure isolation: any failure returns { recovered: false } so the coordinator
//     falls through to the existing strategies unchanged (the coordinator already
//     try/catches recover()).
//   - Strategy-only: no coordinator/registry/pipeline change beyond registering here.

// Canonical frame chain for this step, or null (main frame / no frame context).
// Reads the same fields the codegen path uses, in the same precedence order.
function frameChainOf(ctx: CoordinatorContext): string | null {
  const step = ctx.step as any;
  const loc  = ctx.locatorRecord as any;
  const raw  = step.frameContext ?? step.iframeSelector ?? loc.frameChain ?? loc.iframeSelector ?? null;
  return canonicalizeFrameChain(raw);
}

// Frame selector segments of a canonical '#a >> #b' chain.
function frameSegs(chain: string): string[] {
  return chain.split('>>').map(s => s.trim()).filter(Boolean);
}

// Resolve the live Playwright Frame for a chain by descending iframe → contentFrame.
// Returns null if any hop is missing (→ recovered:false → existing strategies continue).
async function resolveFrame(page: Page, chain: string): Promise<any | null> {
  let frame: any = page.mainFrame();
  for (const seg of frameSegs(chain)) {
    const handle = await frame.$(seg).catch(() => null);
    if (!handle) return null;
    const child = await handle.contentFrame().catch(() => null);
    if (!child) return null;
    frame = child;
  }
  return frame;
}

// Frame-scoped locator root: page.frameLocator('#a').frameLocator('#b')...
// Mirrors the frozen '>>' chain reduction used everywhere else (codegen __buildLoc).
function frameLocatorRoot(page: Page, chain: string): any {
  return frameSegs(chain).reduce((acc: any, seg: string) => acc.frameLocator(seg), page as any);
}

const FrameStrategy: RecoveryStrategy = {
  name:     'FrameStrategy',
  priority: 90, // between PipelineRetryStrategy (100) and HealingStrategy (80)
  canHandle(_decision, ctx) {
    // Only when a HealingProfile was recorded AND this step lives inside a frame.
    return !!ctx.locatorRecord.healingProfile && !!frameChainOf(ctx);
  },
  async recover(_decision, ctx) {
    const chain   = frameChainOf(ctx);
    const profile = ctx.locatorRecord.healingProfile;
    if (!chain || !profile) {
      return { recovered: false, strategy: FrameStrategy.name,
               explanation: 'No frame context or healing profile — deferring to other strategies.' };
    }

    const frame = await resolveFrame(ctx.page, chain);
    if (!frame) {
      return { recovered: false, strategy: FrameStrategy.name,
               explanation: `Frame chain "${chain}" was not resolvable at play time.` };
    }

    let domCandidates: import('./healingEngine').DomCandidate[];
    try {
      domCandidates = await frame.evaluate(DOM_SCAN_SCRIPT) as import('./healingEngine').DomCandidate[];
    } catch (e) {
      return { recovered: false, strategy: FrameStrategy.name,
               explanation: `Frame DOM scan failed for "${chain}": ${(e as Error).message}` };
    }

    const scored = scoreCandidates(profile, domCandidates, ctx.step.keyword);
    const best   = scored[0];

    if (!best || best.score < T3_AUTO_THRESHOLD) {
      const topScore = best?.score ?? 0;
      return { recovered: false, strategy: FrameStrategy.name,
               explanation: `T3 best candidate in frame "${chain}" scored ${topScore} ` +
                            `(below threshold ${T3_AUTO_THRESHOLD}). ${scored.length} candidates evaluated.` };
    }

    return {
      recovered:   true,
      locator:     frameLocatorRoot(ctx.page, chain).locator(best.bestSelector),
      strategy:    FrameStrategy.name,
      explanation: `T3 healed inside frame "${chain}" to "${best.bestSelector}" ` +
                   `(type ${best.bestType}, score ${best.score}). ${scored.length} candidates evaluated.`,
    };
  },
};

// ── Recovery Strategy Registry ─────────────────────────────────────────────────
// Ordered by priority desc — coordinator iterates in this order,
// but canHandle() gates which strategies actually run.
// Add new strategies here; never modify the coordinator to add special cases.

export const RECOVERY_STRATEGIES: RecoveryStrategy[] = [
  PipelineRetryStrategy, // 100 — re-evaluate after DOM stabilises (cheap, no DOM scan)
  FrameStrategy,         // 90  — frame-scoped T3 (only when a frame context exists)
  HealingStrategy,       // 80  — T3 DOM similarity, main frame (expensive, but thorough)
];

export { PipelineRetryStrategy, HealingStrategy, FrameStrategy };
