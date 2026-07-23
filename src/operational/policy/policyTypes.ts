/**
 * policyTypes.ts — Operational Platform (Bucket A, WP-O9)
 *
 * Contracts for the Operational Policy Engine — the reserved governance layer:
 *
 *   Streams -> Index -> Analytics -> [ Policy Engine ] -> proposed decisions
 *
 * This is the operational analog of the Resolver's ADR-005 governance chain
 * (Metrics -> Observations -> Recommendations -> PolicyChange). It reuses the two
 * shapes that chain established:
 *
 *   1. decisionEngine.decide() — a PURE evaluate(context, policy) -> decision that
 *      is structured and explainable, with no I/O and no side effects.
 *   2. recommendationEngine — a priority-ordered provider registry whose failures
 *      are isolated, whose output is an OPINION never applied automatically, and
 *      whose every item must CITE its basis. An empty registry yields empty output,
 *      never a throw.
 *
 * WP-O9 ships the harness EMPTY: PolicyContext + PolicyDecision + PolicyRule +
 * an empty POLICY_RULES registry. No rule exists yet — evaluatePolicies() over the
 * empty registry returns a well-formed NO_OP. Rules arrive only once W0 telemetry
 * gives them evidence to stand on (Bucket B).
 *
 * NEVER AUTO-APPLIED: like a Recommendation, a PolicyDecision is a PROPOSAL. The
 * engine proposes; a human disposes. Nothing here mutates a policy, writes a
 * stream, or touches the frozen Reliability Engine.
 */
import type { OperationalIndex } from '../index/operationalIndex';
import type { IndexedEvent } from '../index/indexTypes';

/** Bump when the PolicyDecision shape changes. Mirrors RECOMMENDATION_SCHEMA_VERSION. */
export const POLICY_SCHEMA_VERSION = 1;

/**
 * PolicyContext — the READ-ONLY input a rule evaluates over.
 *
 * Confirmed input surface (WP-O9): the operational index + its query surface,
 * mirroring how WP-O7 analytics compute functions take IndexedEvent[]. A rule
 * reads via `index` (the query.ts helpers all take an OperationalIndex) or the
 * `events` convenience snapshot; it never loads streams itself. The impure index
 * rebuild is a service boundary that does NOT exist yet — deferred until the first
 * rule needs it, exactly as analyticsService is the only impure reader in WP-O7.
 */
export interface PolicyContext {
  /** The correlation spine + read-only query surface (query.ts helpers). */
  index:  OperationalIndex;
  /** All indexed events, chronological — a convenience snapshot of index.all(). */
  events: IndexedEvent[];
}

/**
 * PolicyOutcome — the aggregate verdict of one evaluate() pass.
 *
 * NO_OP is the empty state: no rule proposed anything (the only reachable outcome
 * while POLICY_RULES is empty). DECISIONS_PROPOSED means ≥1 decision awaits human
 * review. There is deliberately no APPLIED / REJECTED outcome — disposition is a
 * human act outside this engine.
 */
export type PolicyOutcome = 'NO_OP' | 'DECISIONS_PROPOSED';

/**
 * PolicyDecision — one governance decision PROPOSED by a rule.
 *
 * Structured and explainable like decisionEngine's DecisionResult, and — like a
 * Recommendation — it must CITE its basis. `basis` is the cite-your-work invariant
 * the engine enforces: a decision with no basis is dropped, because "why did the
 * engine propose this?" must always have an answer (locatorIds, eventIds, or an
 * analytics/observation id the rule reasoned from).
 */
export interface PolicyDecision {
  schemaVersion: number;
  /** Which rule proposed this — the provenance handle. */
  ruleName:      string;
  /** Rule-defined decision slug, e.g. 'quarantine-locator'. Open until rules exist. */
  kind:          string;
  /** Correlation/analytics ids this decision rests on. MUST be non-empty. */
  basis:         string[];
  /** Human-readable justification — why this decision follows from the basis. */
  explanation:   string;
  /**
   * The proposed change, if any. NEVER applied automatically — a human acts on it.
   * Mirrors Recommendation.targetPolicy/targetValue.
   */
  proposal?: {
    targetPolicy?: string;
    targetValue?:  number | string;
  };
}

/**
 * PolicyRule — a registered evaluator. Same registry contract as
 * RecommendationProvider: named, priority-ordered, and it must never throw
 * (the engine isolates it regardless). It PROPOSES decisions; it never applies
 * them and never mutates the context it is handed.
 */
export interface PolicyRule {
  name:     string;
  priority: number;
  /** Returns proposed decisions derived from the context. Must never throw. */
  evaluate(ctx: PolicyContext): PolicyDecision[];
}

/** What one evaluate() pass produced, including what it refused. */
export interface PolicyEvalMeta {
  rulesEvaluated:    number;
  /** Rules whose evaluate() threw — isolated, counted, never fatal. */
  rulesFailed:       number;
  decisionsProposed: number;
  /** Decisions dropped for citing no basis — the enforced invariant. */
  decisionsDropped:  number;
}

/** The pure output of evaluatePolicies(). */
export interface PolicyEvaluation {
  outcome:     PolicyOutcome;
  /** Proposed decisions, priority-ordered then by ruleName for determinism. */
  decisions:   PolicyDecision[];
  /** Human-readable summary of the pass. */
  explanation: string;
  meta:        PolicyEvalMeta;
}
