/**
 * policyRules.ts — Operational Platform (Bucket A, WP-O9)
 *
 * The policy rule registry. EMPTY by design.
 *
 * WP-O9 is the framework skeleton: evaluate -> decision with NO rules. A rule is a
 * governance decision the platform is confident enough to PROPOSE — quarantine
 * this locator, escalate this healing tier, flag this resolver skip rate. None of
 * those exist yet because none has W0 telemetry to stand on (that is Bucket B).
 *
 * To add a rule when the evidence exists: implement PolicyRule (pure, never throws,
 * every PolicyDecision must cite its basis), and push it here. The engine picks it
 * up by priority — no other wiring. Until then, evaluatePolicies() over this empty
 * array returns a well-formed NO_OP, exactly as an empty RecommendationProvider
 * registry yields no recommendations.
 */
import type { PolicyRule } from './policyTypes';

// Add new rules here. Priority controls evaluation order (highest first), mirroring
// RECOMMENDATION_PROVIDERS. Empty until a rule has telemetry to justify it.
export const POLICY_RULES: PolicyRule[] = [];
