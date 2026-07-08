/**
 * evidenceEvaluator.ts — Phase 3B: Evidence Evaluation Engine
 *
 * Implements the Scoring Provider pipeline. Given a Candidate set (Phase 3A output)
 * and the stored ResolverContext (signals from locators.json), each provider evaluates
 * available evidence and contributes points toward a candidate's total confidence.
 *
 * Architecture Laws enforced here:
 *   Law 4 — Scoring Providers only score candidates. They must never choose a winner.
 *   Law 7 — All providers are isolated (try/catch; failure never stops evaluation).
 *   Law 5 — Decision Engine (Phase 3C) is the sole component that selects the winner.
 *
 * Design principles:
 *   • Evidence, not probability — scores are additive contributions, not percentages.
 *     "ARIA +40, Text +30, Image +20" is more valuable than an opaque "90".
 *   • Policy-driven weights — providers know HOW to evaluate, not WHAT to weight.
 *     ScorePolicy carries the weights; providers are stateless and reusable.
 *   • Explainability from day 1 — every point awarded is traceable to a reason string.
 *     This enables debugging, telemetry, tuning, and future LLM prompts.
 *
 * Output: Candidates with `score` and `evidence[]` populated.
 * No winner is chosen here. No execution code reads this until Phase 3C.
 */

import type { ResolverContext, Candidate, ScoreContribution } from './candidateCollector';

// ── Score Policy ───────────────────────────────────────────────────────────────
// Weights live in the policy, NOT in the providers.
// Future: EnterprisePolicy, MobilePolicy, ReactPolicy — swap without touching providers.

export interface ScorePolicy {
  /** Exact aria-label match */
  ariaExact:        number;
  /** Partial aria-label match (substring) */
  ariaPartial:      number;
  /** Exact visible text match (innerText) */
  textExact:        number;
  /** Partial text match */
  textPartial:      number;
  /** img[alt] match */
  imgAlt:           number;
  /** Stable class token match */
  classToken:       number;
  /** Primary selector is the source (baseline trust) */
  primarySelector:  number;
  /** Role attribute match */
  roleMatch:        number;
}

export const DefaultScorePolicy: ScorePolicy = {
  ariaExact:       40,
  ariaPartial:     15,
  textExact:       30,
  textPartial:     10,
  imgAlt:          20,
  classToken:       8,
  primarySelector: 25,
  roleMatch:       12,
};

// ── Scoring Provider contract ──────────────────────────────────────────────────
// Mirrors CandidateProvider (Phase 3A). evaluate() returns zero or more
// ScoreContributions for a given candidate + context + policy.
// Never throws — failures return [] and are counted in diagnostics.

export interface ScoringProvider {
  name:     string;
  priority: number;
  evaluate(
    candidate: Candidate,
    ctx:       ResolverContext,
    policy:    ScorePolicy,
  ): ScoreContribution[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function sig(ctx: ResolverContext, key: string): string | null {
  const entry = ctx.signals?.[key];
  return typeof entry?.value === 'string' ? entry.value : null;
}

function sigArr(ctx: ResolverContext, key: string): string[] | null {
  const entry = ctx.signals?.[key];
  return Array.isArray(entry?.value) ? entry.value as string[] : null;
}

// ── Scoring Providers ──────────────────────────────────────────────────────────

const AriaScoreProvider: ScoringProvider = {
  name:     'ARIA',
  priority: 100,
  evaluate(candidate, ctx, policy) {
    const contributions: ScoreContribution[] = [];
    const storedAriaLabel = sig(ctx, 'ariaLabel');
    if (!storedAriaLabel) return contributions;

    const candidateAriaLabel = candidate.metadata?.['signalValue'] as string | undefined;

    if (candidate.source === 'ARIA') {
      if (candidateAriaLabel && candidateAriaLabel === storedAriaLabel) {
        contributions.push({
          provider:     'ARIA',
          contribution: policy.ariaExact,
          reason:       `Accessible name matched exactly: "${storedAriaLabel}"`,
        });
      } else if (candidateAriaLabel && storedAriaLabel.includes(candidateAriaLabel)) {
        contributions.push({
          provider:     'ARIA',
          contribution: policy.ariaPartial,
          reason:       `Accessible name partial match: "${candidateAriaLabel}" within "${storedAriaLabel}"`,
        });
      }
    }

    // Role match bonus
    const storedRole = sig(ctx, 'role');
    if (storedRole && candidate.selector.includes(`[role="${storedRole}"]`)) {
      contributions.push({
        provider:     'ARIA',
        contribution: policy.roleMatch,
        reason:       `Role attribute matched: "${storedRole}"`,
      });
    }

    return contributions;
  },
};

const ImageScoreProvider: ScoringProvider = {
  name:     'Image',
  priority: 85,
  evaluate(candidate, ctx, policy) {
    if (candidate.source !== 'Image') return [];
    const storedImgAlt = sig(ctx, 'imgAlt');
    const candidateImgAlt = candidate.metadata?.['signalValue'] as string | undefined;
    if (!storedImgAlt || !candidateImgAlt) return [];

    if (candidateImgAlt === storedImgAlt) {
      return [{
        provider:     'Image',
        contribution: policy.imgAlt,
        reason:       `img[alt] matched exactly: "${storedImgAlt}"`,
      }];
    }
    return [];
  },
};

const TextScoreProvider: ScoringProvider = {
  name:     'Text',
  priority: 80,
  evaluate(candidate, ctx, policy) {
    if (candidate.source !== 'Text') return [];
    const contributions: ScoreContribution[] = [];

    const storedInnerText  = sig(ctx, 'innerText');
    const storedTextContent = sig(ctx, 'textContent');
    const candidateText    = candidate.metadata?.['signalValue'] as string | undefined;

    if (!candidateText) return contributions;

    // Exact match against innerText
    if (storedInnerText && candidateText === storedInnerText) {
      contributions.push({
        provider:     'Text',
        contribution: policy.textExact,
        reason:       `Visible text matched exactly: "${storedInnerText}"`,
      });
    } else if (storedTextContent && candidateText === storedTextContent.trim()) {
      // Trimmed textContent match — slightly less reliable (trailing whitespace)
      contributions.push({
        provider:     'Text',
        contribution: policy.textExact - 5,
        reason:       `Text content matched (trimmed): "${storedTextContent.trim()}"`,
      });
    } else if (storedInnerText && storedInnerText.includes(candidateText)) {
      contributions.push({
        provider:     'Text',
        contribution: policy.textPartial,
        reason:       `Partial text match: "${candidateText}" within "${storedInnerText}"`,
      });
    }

    return contributions;
  },
};

const ClassScoreProvider: ScoringProvider = {
  name:     'Class',
  priority: 40,
  evaluate(candidate, ctx, policy) {
    const contributions: ScoreContribution[] = [];
    const storedTokens = sigArr(ctx, 'classTokens');
    if (!storedTokens?.length) return contributions;

    // Score based on how many stored class tokens appear in the candidate selector
    const matchedTokens = storedTokens.filter(t => candidate.selector.includes(t));
    if (matchedTokens.length > 0) {
      // Scale contribution by match ratio — partial match earns partial credit
      const ratio       = matchedTokens.length / storedTokens.length;
      const contribution = Math.round(policy.classToken * ratio);
      if (contribution > 0) {
        contributions.push({
          provider:     'Class',
          contribution,
          reason:       `${matchedTokens.length}/${storedTokens.length} class tokens matched: [${matchedTokens.join(', ')}]`,
        });
      }
    }

    return contributions;
  },
};

const PrimarySelectorScoreProvider: ScoringProvider = {
  name:     'PrimarySelector',
  priority: 60,
  evaluate(candidate, ctx, policy) {
    if (candidate.source !== 'CSS') return [];
    if (candidate.selector !== ctx.primarySelector) return [];
    return [{
      provider:     'PrimarySelector',
      contribution: policy.primarySelector,
      reason:       'Candidate is the primary stored selector — baseline trust',
    }];
  },
};

// ── Scoring Provider registry ──────────────────────────────────────────────────
// New scoring dimensions → push a new provider here.
// Never embed weights inside providers. Never select a winner here.

export const SCORING_PROVIDERS: ScoringProvider[] = [
  AriaScoreProvider,            // 100 — most semantically authoritative
  ImageScoreProvider,           // 85  — stable when present
  TextScoreProvider,            // 80  — visible text evidence
  PrimarySelectorScoreProvider, // 60  — baseline trust in stored selector
  ClassScoreProvider,           // 40  — weakest signal, useful as tiebreaker
];

// ── Evidence evaluation diagnostics ───────────────────────────────────────────

export interface EvidenceEvaluationMeta {
  providersExecuted:  number;
  providersSucceeded: number;
  providersFailed:    number;
  candidatesScored:   number;
  durationMs:         number;
}

// ── evaluateEvidence() ─────────────────────────────────────────────────────────
// Runs all scoring providers over every candidate.
// Returns a NEW array of scored candidates — input is never mutated.
// Architecture invariant: each stage returns new data; no stage mutates its input.
// NO WINNER IS CHOSEN HERE. That is Phase 3C (Decision Engine).

export function evaluateEvidence(
  candidates: Candidate[],
  ctx:        ResolverContext,
  policy:     ScorePolicy = DefaultScorePolicy,
): {
  candidates: Candidate[];
  meta:       EvidenceEvaluationMeta;
} {
  const providersSorted = SCORING_PROVIDERS.slice().sort((a, b) => b.priority - a.priority);
  let succeeded = 0, failed = 0;
  const t0 = Date.now();

  // Clone each candidate so callers' arrays are never mutated.
  // score and evidence are initialised on the clone, not on the original.
  const scored: Candidate[] = candidates.map(c => ({ ...c, score: 0, evidence: [] as ScoreContribution[] }));

  for (const candidate of scored) {
    for (const provider of providersSorted) {
      try {
        const contributions = provider.evaluate(candidate, ctx, policy);
        candidate.evidence!.push(...contributions);
        for (const c of contributions) candidate.score = (candidate.score ?? 0) + c.contribution;
        succeeded++;
      } catch (_) {
        failed++;
        // Provider failure is isolated — evaluation continues for remaining providers
      }
    }

    // Cap at 100 — scores are additive evidence contributions, not raw percentages
    candidate.score = Math.min(100, candidate.score ?? 0);
  }

  // Sort descending by score — highest confidence first.
  // Returns a new sorted array; never mutates the caller's candidate list.
  const result = scored.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  return {
    candidates: result,
    meta: {
      providersExecuted:  providersSorted.length,
      providersSucceeded: succeeded,
      providersFailed:    failed,
      candidatesScored:   result.length,
      durationMs:         Date.now() - t0,
    },
  };
}
