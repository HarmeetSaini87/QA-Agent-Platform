/**
 * candidateCollector.ts — Phase 3A: Candidate Generation
 *
 * Implements the Candidate Provider pipeline: given stored locator metadata
 * and signals, produces a set of plausible element candidates WITHOUT scoring,
 * ranking, or making any execution decision.
 *
 * Architecture Laws enforced here:
 *   Law 3 — Candidate Providers only discover candidates (no ranking/rejection).
 *   Law 7 — All providers are isolated (try/catch; failure never stops pipeline).
 *   Law 8 — New framework support goes into providers, never into core.
 *
 * Output feeds Phase 3B (Candidate Scoring) which feeds Phase 3C (Decision Engine).
 * No execution code reads this output until Phase 3C is complete.
 */

import type { SignalMap } from '../data/types';

// ── Candidate model ────────────────────────────────────────────────────────────
// Candidates are expressed as selector strings + metadata, NOT live DOM elements.
// This keeps the collector pure (no Playwright Page dependency) and testable in
// isolation. The scoring phase (3B) queries the actual page using these selectors.

// One piece of evidence contributed by a single Scoring Provider.
// Populated in Phase 3B (Evidence Evaluation). Undefined in Phase 3A output.
export interface ScoreContribution {
  /** Which scoring provider produced this contribution */
  provider:     string;
  /** Points contributed — additive, not a final score */
  contribution: number;
  /** Human-readable reason — explains why these points were awarded */
  reason:       string;
}

export interface Candidate {
  /** Selector string that can be passed to Playwright page.locator() */
  selector:     string;
  /** Playwright selector type hint — css, text, role, testid, xpath */
  selectorType: 'css' | 'text' | 'role' | 'testid' | 'xpath';
  /** Provider that produced this candidate */
  source:       string;
  /** Human-readable reason — why this selector was derived */
  reason:       string;
  /** Optional structured metadata — available to Scoring Providers without re-querying */
  metadata?:    Record<string, unknown>;
  // ── Phase 3B fields (Evidence Evaluation) — undefined until scored ──────────
  /** Aggregated confidence score (0–100). Undefined until evaluateEvidence() runs. */
  score?:       number;
  /** All evidence contributions that built the score. Undefined until Phase 3B. */
  evidence?:    ScoreContribution[];
}

// ── Provider contract ──────────────────────────────────────────────────────────
// Mirrors the Signal Provider contract (Phase 1) — same pattern, execution side.
// collect(ctx) returns zero or more candidates; it never throws (provider isolates
// its own errors and returns [] on failure).

export interface ResolverContext {
  /** The stored primary selector */
  primarySelector:  string;
  /** The stored selector type */
  selectorType:     string;
  /** Stored signals from locators.json — may be undefined for pre-Phase-1 recordings */
  signals?:         SignalMap | null;
  /** Page key for context (optional) */
  pageKey?:         string | null;
  /** Event type that was recorded (CLICK, FILL, etc.) */
  eventType?:       string;
}

export interface CandidateProvider {
  name:     string;
  priority: number;
  collect(ctx: ResolverContext): Candidate[];
}

// ── Candidate Providers ────────────────────────────────────────────────────────
// Phase 3A providers: CSS, Text, ARIA, Image.
// Deferred: React Flow, AG Grid, Monaco, Canvas, SVG similarity, DOM similarity.

const CSSCandidateProvider: CandidateProvider = {
  name:     'CSS',
  priority: 100,
  collect(ctx) {
    if (!ctx.primarySelector) return [];
    return [{
      selector:     ctx.primarySelector,
      selectorType: (ctx.selectorType as Candidate['selectorType']) || 'css',
      source:       'CSS',
      reason:       'Primary stored selector',
      metadata:     { originalSelectorType: ctx.selectorType },
    }];
  },
};

const TextCandidateProvider: CandidateProvider = {
  name:     'Text',
  priority: 80,
  collect(ctx) {
    if (!ctx.signals) return [];
    const candidates: Candidate[] = [];

    const innerText = ctx.signals['innerText'];
    if (innerText?.value && typeof innerText.value === 'string' && innerText.value.length >= 2) {
      candidates.push({
        selector:     `:has-text("${innerText.value.replace(/"/g, '\\"')}")`,
        selectorType: 'css',
        source:       'Text',
        reason:       `Stored innerText signal (confidence ${innerText.confidence})`,
        metadata:     { signalValue: innerText.value, signalConfidence: innerText.confidence },
      });
    }

    // Normalized text without trailing whitespace — avoids textContent trailing-space issue
    const textContent = ctx.signals['textContent'];
    if (
      textContent?.value &&
      typeof textContent.value === 'string' &&
      textContent.value.length >= 2 &&
      textContent.value.trim() !== (innerText?.value ?? '')
    ) {
      candidates.push({
        selector:     `:has-text("${textContent.value.trim().replace(/"/g, '\\"')}")`,
        selectorType: 'css',
        source:       'Text',
        reason:       `Stored textContent signal (trimmed, confidence ${textContent.confidence})`,
        metadata:     { signalValue: textContent.value, signalConfidence: textContent.confidence },
      });
    }

    return candidates;
  },
};

const AriaCandidateProvider: CandidateProvider = {
  name:     'ARIA',
  priority: 95,
  collect(ctx) {
    if (!ctx.signals) return [];
    const candidates: Candidate[] = [];

    const ariaLabel = ctx.signals['ariaLabel'];
    if (ariaLabel?.value && typeof ariaLabel.value === 'string') {
      candidates.push({
        selector:     `[aria-label="${ariaLabel.value.replace(/"/g, '\\"')}"]`,
        selectorType: 'css',
        source:       'ARIA',
        reason:       `Stored aria-label signal (confidence ${ariaLabel.confidence})`,
        metadata:     { signalValue: ariaLabel.value, signalConfidence: ariaLabel.confidence },
      });
    }

    const ariaLabelledbyText = ctx.signals['ariaLabelledbyText'];
    if (ariaLabelledbyText?.value && typeof ariaLabelledbyText.value === 'string') {
      // We can't reconstruct aria-labelledby id, but we can use the resolved text as a fallback
      candidates.push({
        selector:     `:has-text("${ariaLabelledbyText.value.replace(/"/g, '\\"')}")`,
        selectorType: 'css',
        source:       'ARIA',
        reason:       `Stored aria-labelledby resolved text (confidence ${ariaLabelledbyText.confidence})`,
        metadata:     { signalValue: ariaLabelledbyText.value, signalConfidence: ariaLabelledbyText.confidence },
      });
    }

    const role = ctx.signals['role'];
    if (role?.value && typeof role.value === 'string') {
      const ariaVal = typeof ariaLabel?.value === 'string' ? ariaLabel.value : null;
      if (ariaVal) {
        // Combine role + aria-label for a scoped selector
        candidates.push({
          selector:     `[role="${role.value}"][aria-label="${ariaVal.replace(/"/g, '\\"')}"]`,
          selectorType: 'css',
          source:       'ARIA',
          reason:       `Stored role + aria-label combined (confidence ${role.confidence})`,
          metadata:     { role: role.value, ariaLabel: ariaVal },
        });
      }
    }

    return candidates;
  },
};

const ImageCandidateProvider: CandidateProvider = {
  name:     'Image',
  priority: 85,
  collect(ctx) {
    if (!ctx.signals) return [];
    const imgAlt = ctx.signals['imgAlt'];
    const imgAltVal = typeof imgAlt?.value === 'string' ? imgAlt.value : null;
    if (!imgAltVal) return [];

    return [{
      selector:     `:has(img[alt="${imgAltVal.replace(/"/g, '\\"')}"])`,
      selectorType: 'css',
      source:       'Image',
      reason:       `Stored img[alt] signal (confidence ${imgAlt.confidence})`,
      metadata:     { signalValue: imgAltVal, signalConfidence: imgAlt!.confidence },
    }];
  },
};

// ── Provider registry ──────────────────────────────────────────────────────────
// Ordered by priority (desc). New framework providers → push here.
// Never add if (Angular) / if (React) to the core below.

export const CANDIDATE_PROVIDERS: CandidateProvider[] = [
  AriaCandidateProvider,      // 95 — most semantically authoritative
  ImageCandidateProvider,     // 85 — stable when present
  TextCandidateProvider,      // 80 — reliable for nav/menu items
  CSSCandidateProvider,       // 100 overridden — always included as baseline
];

// ── Candidate collection diagnostics ──────────────────────────────────────────

export interface CandidateCollectionMeta {
  providersExecuted:  number;
  providersSucceeded: number;
  providersFailed:    number;
  candidatesTotal:    number;
  durationMs:         number;
}

// ── collectCandidates() ────────────────────────────────────────────────────────
// Single pass over all providers. Returns deduplicated candidate list + diagnostics.
// Never throws — provider failures are fully isolated.
// Phase 3B (Scoring) consumes this output.

export function collectCandidates(ctx: ResolverContext): {
  candidates:  Candidate[];
  meta:        CandidateCollectionMeta;
} {
  const sorted = CANDIDATE_PROVIDERS.slice().sort((a, b) => b.priority - a.priority);
  const all: Candidate[] = [];
  let succeeded = 0, failed = 0;
  const t0 = Date.now();

  for (const provider of sorted) {
    try {
      const hits = provider.collect(ctx);
      all.push(...hits);
      succeeded++;
    } catch (_) {
      failed++;
      // Provider failure is isolated — pipeline continues
    }
  }

  // Deduplicate by selector string — preserve first occurrence (highest priority provider)
  const seen = new Set<string>();
  const candidates = all.filter(c => {
    if (seen.has(c.selector)) return false;
    seen.add(c.selector);
    return true;
  });

  return {
    candidates,
    meta: {
      providersExecuted:  sorted.length,
      providersSucceeded: succeeded,
      providersFailed:    failed,
      candidatesTotal:    candidates.length,
      durationMs:         Date.now() - t0,
    },
  };
}
