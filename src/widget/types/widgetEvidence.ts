import type { FrameworkHints, SignalMap } from '../../data/types';
import type { RecorderEvent } from '../../utils/recorderParser';

// MF-02 (Repository Integrity Repair): re-export FrameworkHints so the already-committed
// widgetClassificationEvent.ts (which imports it from this module) resolves. No new type —
// this is the canonical FrameworkHints from data/types, surfaced through this barrel.
export type { FrameworkHints } from '../../data/types';

export interface WidgetEvidence {
  widgetRule:          string | null;
  frameworkHints:      FrameworkHints;
  signals:             SignalMap | null;
  /** Browser-side detection confidence (0–100). 100 = WIDGET_RULES matched; 0 = no match. */
  detectionConfidence: number;
  matchedDetectors:    string[];
}

export function emptyFrameworkHints(): FrameworkHints {
  return {
    angular: false, react: false, vue: false,
    primeng: false, materialAngular: false, materialReact: false,
    antDesign: false, reactFlow: false, jquery: false, jqueryUi: false,
    knockout: false, extjs: false, salesforceLwc: false, salesforceAura: false,
    sapUi5: false, blazor: false, aspNetWebForms: false, telerik: false,
    syncfusion: false, nextJs: false, nuxtJs: false, unknown: true,
  };
}

export function buildWidgetEvidence(event: RecorderEvent): WidgetEvidence {
  return {
    widgetRule:          event.widgetRule          ?? null,
    frameworkHints:      event.frameworkHints       ?? emptyFrameworkHints(),
    signals:             event.signals              ?? null,
    detectionConfidence: event.widgetRule ? 100 : 0,
    matchedDetectors:    event.widgetRule ? [event.widgetRule] : [],
  };
}
