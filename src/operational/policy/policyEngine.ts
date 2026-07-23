/**
 * policyEngine.ts — Operational Platform (Bucket A, WP-O9)
 *
 * The pure policy evaluation harness. Reuses the Resolver ADR-005 pattern:
 *   - decisionEngine.decide(): a pure evaluate(context) -> structured, explainable
 *     decision, with no I/O and no side effects.
 *   - recommendationEngine.deriveRecommendations(): a priority-ordered registry
 *     whose rule failures are isolated (try/catch), whose every emitted item must
 *     cite its basis, and whose empty registry yields empty output — never a throw.
 *
 * PURE: no filesystem, no counters, no clock. Given the same PolicyContext and the
 * same rules it returns the same PolicyEvaluation — which is why the context is
 * built for it (makePolicyContext) rather than loaded by it. The impure index
 * rebuild lives at a service boundary that does not exist yet (deferred with the
 * first rule), exactly as analyticsService is WP-O7's only impure reader.
 *
 * PROPOSES, NEVER APPLIES: the output is a set of proposed PolicyDecisions awaiting
 * human disposition. Nothing here mutates a policy, a stream, the context, or the
 * frozen Reliability Engine.
 */
import type { OperationalIndex } from '../index/operationalIndex';
import { POLICY_RULES } from './policyRules';
import type {
  PolicyContext,
  PolicyDecision,
  PolicyEvaluation,
  PolicyRule,
} from './policyTypes';

/**
 * makePolicyContext() — build the read-only evaluation context from an index.
 *
 * PURE: `index.all()` returns a fresh copy, so the snapshot cannot be used to
 * mutate the index later. This is the seam where an impure loader (a future
 * policyService, mirroring analyticsService.loadAnalyticsIndex) would hand the
 * engine its input — the engine itself never learns where streams live.
 */
export function makePolicyContext(index: OperationalIndex): PolicyContext {
  return { index, events: index.all() };
}

/**
 * evaluatePolicies() — run the registered rules against a context.
 *
 * Public API — pure function. Runs rules highest-priority first, isolates any that
 * throw, enforces the cite-your-basis invariant, and returns a structured,
 * deterministically-ordered PolicyEvaluation. An empty registry yields NO_OP.
 *
 * @param ctx   the read-only context (see makePolicyContext).
 * @param rules defaults to POLICY_RULES (empty until Bucket B).
 */
export function evaluatePolicies(
  ctx: PolicyContext,
  rules: PolicyRule[] = POLICY_RULES,
): PolicyEvaluation {
  // Highest priority first, mirroring deriveRecommendations. slice() so a caller's
  // registry is never reordered by our sort.
  const sorted = rules.slice().sort((a, b) => b.priority - a.priority);

  const decisions: PolicyDecision[] = [];
  let rulesFailed = 0;
  let decisionsDropped = 0;

  for (const rule of sorted) {
    let proposed: PolicyDecision[];
    try {
      proposed = rule.evaluate(ctx);
    } catch (e) {
      // Rule failure is isolated — one bad rule never denies the platform the
      // rest of its governance, exactly as a throwing RecommendationProvider is
      // skipped rather than allowed to abort the pass.
      rulesFailed++;
      console.warn(`[PolicyEngine] rule '${rule.name}' threw:`, (e as Error)?.message);
      continue;
    }

    for (const d of proposed) {
      // Cite-your-basis invariant: a decision with no basis is unexplainable and
      // is dropped, mirroring the observationIds contract in the recommendation
      // engine. "Why did the engine propose this?" must always have an answer.
      if (!d.basis || d.basis.length === 0) {
        decisionsDropped++;
        console.warn(
          `[PolicyEngine] rule '${rule.name}' proposed decision '${d.kind}' ` +
          'with no basis — dropped.',
        );
        continue;
      }
      decisions.push(d);
    }
  }

  // Deterministic order: rule priority (desc) is preserved by iteration; break ties
  // by ruleName then kind so two runs of identical input are byte-identical.
  const priorityOf = new Map(sorted.map((r, i) => [r.name, i]));
  decisions.sort((a, b) => {
    const pa = priorityOf.get(a.ruleName) ?? 0;
    const pb = priorityOf.get(b.ruleName) ?? 0;
    if (pa !== pb) return pa - pb;
    if (a.ruleName !== b.ruleName) return a.ruleName < b.ruleName ? -1 : 1;
    return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
  });

  const outcome = decisions.length > 0 ? 'DECISIONS_PROPOSED' : 'NO_OP';
  const explanation = decisions.length === 0
    ? `No policy decisions proposed (${sorted.length} rule(s) evaluated).`
    : `${decisions.length} policy decision(s) proposed for review ` +
      `from ${sorted.length} rule(s).`;

  return {
    outcome,
    decisions,
    explanation,
    meta: {
      rulesEvaluated:    sorted.length,
      rulesFailed,
      decisionsProposed: decisions.length,
      decisionsDropped,
    },
  };
}
