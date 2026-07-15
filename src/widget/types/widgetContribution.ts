export interface WidgetContribution {
  provider:           string;
  widgetType:         string;
  framework:          string | null;
  /** Server-side provider confidence (0–100). Value sourced from WidgetDecisionPolicy. */
  providerConfidence: number;
  capabilities:       string[];
  /** Provider-owned opaque metadata. No consumer outside the owning provider may depend on structure. */
  interactionHints:   Record<string, unknown>;
  reason:             string;
}

/**
 * Validate a contribution before it enters the Decision Engine.
 * One bad provider must never corrupt the ranking.
 */
export function validateContribution(c: WidgetContribution): boolean {
  if (!c.provider || typeof c.provider !== 'string')         return false;
  if (!c.widgetType || typeof c.widgetType !== 'string')     return false;
  if (typeof c.providerConfidence !== 'number')               return false;
  if (c.providerConfidence < 0 || c.providerConfidence > 100) return false;
  if (!Array.isArray(c.capabilities))                         return false;
  return true;
}
