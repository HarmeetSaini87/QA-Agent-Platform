/**
 * types.ts — shared data model types
 */

// OLD: type Role = 'admin' | 'tester' | 'viewer';
export type Role = 'admin' | 'editor' | 'tester' | 'viewer';

export interface User {
  id:                   string;
  username:             string;
  email:                string;
  passwordHash:         string;
  role:                 Role;
  isActive:             boolean;
  forcePasswordChange:  boolean;
  createdAt:            string;
  createdBy:            string | null;
  lastLogin:            string | null;
}

export interface ProjectEnvironment {
  id:   string;
  name: string;   // e.g. "DEV", "QA", "UAT", "PROD"
  url:  string;   // base URL for this environment
}

export interface Project {
  id:           string;
  name:         string;
  description:  string;
  tcIdPrefix:   string;         // e.g. "ABC" → generates ABC-01, ABC-02 …
  tcIdCounter:  number;         // auto-increments per project, starts at 1
  environments: ProjectEnvironment[];
  isActive:     boolean;
  createdAt:    string;
  createdBy:    string;
  jiraProjectKey?: string;         // e.g. "BANK" — overrides global jira-config.json projectKey
  // Legacy — kept for backward compat with old data; ignored by new UI
  appUrl?:      string;
  credentials?: ProjectCredential[];
  flakinessDefaults?: Partial<import('../utils/flakinessEngine').FlakinessConfig>;
  vrtConfig?:         VrtConfig;   // project-level VRT defaults
}

export interface ProjectCredential {
  key:   string;
  value: string;
}

// Known built-in adapters. Registry accepts any string so custom adapters can be added without touching this file.
export type DbEngine = 'mysql' | 'postgresql' | 'mssql' | 'mongodb';

export interface DbConnection {
  id: string;
  projectId: string;
  name: string;            // unique-per-project label, e.g. "staging-mysql"
  type: string;            // DbEngine for built-ins; open string for registered custom adapters
  host: string;
  port: number;
  database: string;        // for mongodb this is the db name
  username: string;
  passwordEnc: string;     // GCM envelope; never returned to the client
  allowWrites: boolean;    // false => DB QUERY rejects non-SELECT/non-find
  createdAt: string;
  createdBy?: string;
}

// ── Visual Regression Testing config ─────────────────────────────────────────
export interface VrtConfig {
  // Pixelmatch tolerance params (project-level defaults; step can override)
  threshold?:         number;   // 0–1 colour diff per pixel, default 0.2
  maxDiffPixels?:     number | null;   // absolute pixel cap; null = disabled
  maxDiffPixelRatio?: number;   // 0–1 ratio of total pixels, default 0.05
  // Capture behaviour
  animations?:        'disabled' | 'allow';  // default 'disabled'
  scale?:             'css' | 'device';      // default 'css'
  caret?:             'hide' | 'initial';    // default 'hide'
  maskColor?:         string;   // CSS color for masked elements, default '#FF00FF'
  stylePath?:         string;   // path to CSS file applied before capture
  timeout?:           number;   // assertion timeout ms
}

// Step-level VRT overrides (superset of VrtConfig + step-only fields)
export interface VrtStepOptions extends Partial<VrtConfig> {
  mask?:            string[];   // CSS selectors to blank before comparison
  omitBackground?:  boolean;    // transparent PNG (for overlay components)
  clip?:            { x: number; y: number; width: number; height: number };  // viewport region (full-page mode only)
}

// ── Phase 4: Resolution Platform policy + telemetry types ────────────────────

/**
 * ResolverMode — explicit intent enum, replaces resolverEnabled: boolean.
 *
 * Legacy  → raw page.locator(); resolver never runs.
 * Shadow  → legacy locator is authoritative (executes); resolver runs in
 *           parallel, emitting telemetry only. No execution risk.
 * Resolver → resolver controls execution; legacy locator is not used.
 *
 * Rollout sequence: Legacy → Shadow → Resolver.
 */
export type ResolverMode = 'Legacy' | 'Shadow' | 'Resolver';

export interface FeatureFlags {
  /** Execution mode — determines which path controls the actual click. */
  mode:             ResolverMode;
  /** Gate: emit ResolutionTelemetry on every resolveElement() call */
  telemetryEnabled: boolean;
  /** Gate: run RecoveryStrategies when Decision Engine returns non-RESOLVED */
  recoveryEnabled:  boolean;
}

export const DefaultFeatureFlags: FeatureFlags = {
  mode:             'Legacy',   // opt-in — legacy execution is the default
  telemetryEnabled: true,
  recoveryEnabled:  true,
};

/**
 * ResolutionPolicy — composed, not flat.
 * Each sub-policy evolves independently.
 *   decision     → "when do we trust a candidate?"
 *   score        → "how much evidence is each signal worth?"
 *   featureFlags → "which capabilities are enabled?"
 */
export interface ResolutionPolicy {
  decision:     import('../utils/decisionEngine').DecisionPolicy;
  score:        import('../utils/evidenceEvaluator').ScorePolicy;
  featureFlags: FeatureFlags;
}

/**
 * ResolutionTelemetry — runtime object emitted on every resolveElement() call.
 * Operational context only — not persisted directly.
 * PersistingTelemetryEmitter transforms this into a ResolutionEvent for storage.
 */
export interface ResolutionTelemetry {
  stepId:                string;          // ScriptStep.id
  locatorId:             string | null;   // Locator.id from locators.json
  pageKey:               string | null;   // normalised URL at recording time
  status:                string;          // DecisionOutcome + recovery suffix
  winnerSelector:        string | null;   // the selector that was actually used
  winnerSource:          string | null;   // provider name: 'CSS'|'ARIA'|'Text'|'Image'|null
  score:                 number | null;   // final score of the winning candidate
  ambiguityGap:          number | null;   // score gap between top-2 candidates (null if <2 candidates)
  candidateCount:        number;
  recoveryUsed:          string | null;   // name of RecoveryStrategy that fired, or null
  pipelineStage:         string;          // last stage: 'Decision'|'PipelineRetryStrategy'|'HealingStrategy'
  durationMs:            number;
  providerContributions: import('../utils/candidateCollector').ScoreContribution[] | null;
  // MF-02 (Repository Integrity Repair): declared to match the already-committed
  // M4 Shadow Mode consumers (resolutionCoordinator.ts writes it, persistingTelemetryEmitter
  // reads it). Shape copied verbatim from ResolutionEvent.shadowComparison (analytical schema).
  // Present only when mode === 'Shadow'; null otherwise. Additive/optional — no behavior change.
  shadowComparison?: {
    legacySelector:    string;   // the selector the legacy path used
    predictedSelector: string | null;  // the selector the resolver would have chosen
    selectorMatch:     boolean;  // legacySelector === predictedSelector
  } | null;
}

/**
 * ResolutionEvent — analytical schema for persistence and aggregation.
 * Bounded context is DIFFERENT from ResolutionTelemetry:
 *   ResolutionTelemetry = operational, runtime, ephemeral
 *   ResolutionEvent     = analytical, persisted, designed for time-series queries
 *
 * Every event is versioned so telemetry from before and after a policy change
 * can be distinguished without guessing which policy produced which result.
 */
export interface ResolutionEvent {
  // Identity
  timestamp:             number;          // epoch ms — primary sort key for aggregation
  sessionId:             string;          // groups all events from one test run
  executionId:           string | null;   // suite run ID (e.g. test runner run UUID)

  // Version — critical for comparing policy revisions
  eventSchemaVersion:    number;          // incremented when ResolutionEvent shape changes
  resolverVersion:       string;          // e.g. '1.0.0'
  decisionPolicyVersion: string;          // e.g. 'DefaultDecisionPolicy@1'
  scorePolicyVersion:    string;          // e.g. 'DefaultScorePolicy@1'

  // Step context
  stepId:                string;
  locatorId:             string | null;
  pageKey:               string | null;

  // Decision outcome
  decision:              string;          // DecisionOutcome: RESOLVED|AMBIGUOUS|NOT_FOUND|NEEDS_HEALING
  winnerSource:          string | null;
  candidateCount:        number;
  topScore:              number | null;
  ambiguityGap:          number | null;
  recoveryStrategy:      string | null;

  // Performance
  durationMs:            number;

  // Evidence detail — enables Phase 5B provider effectiveness analysis
  providerContributions: import('../utils/candidateCollector').ScoreContribution[] | null;

  // Shadow Mode only — present when mode === 'Shadow', null otherwise.
  // Captures side-by-side comparison for Prediction Agreement metric (M4 G10A).
  shadowComparison?: {
    legacySelector:    string;   // the selector the legacy path used
    predictedSelector: string | null;  // the selector the resolver would have chosen
    selectorMatch:     boolean;  // legacySelector === predictedSelector
  } | null;
}

// ── Phase 5B: Intelligence Platform types ─────────────────────────────────────

export const EVENT_SCHEMA_VERSION        = 1;
export const METRICS_SCHEMA_VERSION      = 1;
export const OBSERVATION_SCHEMA_VERSION  = 1;
export const RECOMMENDATION_SCHEMA_VERSION = 1;

/**
 * AggregateStats — raw event summaries produced by ResolutionAggregator.
 *
 * Design: OLAP cube, not a report. All dimensions are preserved as counts or
 * raw value arrays so the MetricsEngine can derive ANY metric without a second
 * aggregation pass. Nothing is pre-computed or interpreted here.
 */
export interface AggregateStats {
  metricsSchemaVersion:            number;

  // Time window this aggregate covers
  windowStart:                     number;   // epoch ms (earliest event timestamp)
  windowEnd:                       number;   // epoch ms (latest event timestamp)
  totalEvents:                     number;

  // Dimension counts
  decisionCounts:                  Record<string, number>;   // 'RESOLVED' → 42
  sourceCounts:                    Record<string, number>;   // 'ARIA' → 18
  recoveryCounts:                  Record<string, number>;   // strategy name → count
  pageKeyCounts:                   Record<string, number>;   // pageKey → count
  candidateCountSum:               number;

  // Provider evidence (lossless — arrays let MetricsEngine pick percentiles/averages)
  providerContributionTotals:      Record<string, number>;   // provider → sum of contributions
  providerContributionFrequencies: Record<string, number>;   // provider → appearance count

  // Raw duration samples per pipeline stage — MetricsEngine computes percentiles
  stageDurationSamples:            Record<string, number[]>; // stage → [ms, ms, …]

  // Shadow Mode — populated only when events carry shadowComparison.
  // Enables Prediction Agreement metric (M4 G10A qualification).
  shadowStats?: {
    totalShadowEvents:    number;   // events that carried shadowComparison
    agreementCount:       number;   // selectorMatch === true
    disagreementCount:    number;   // selectorMatch === false
    // agreementRate = agreementCount / totalShadowEvents (computed by MetricsEngine)
  };
}

/**
 * AggregateOptions — filter/scope for ResolutionAggregator.
 *
 * Nested to allow future filter dimensions without breaking the signature.
 */
export interface AggregateOptions {
  /** Override the NDJSON base directory (defaults to data/telemetry). */
  baseDir?: string;
  /** Restrict to events within this time range. */
  timeWindow?: {
    start: number;   // epoch ms
    end:   number;
  };
  /** Narrow to a specific execution context or policy version. */
  filters?: {
    sessionId?:             string;
    executionId?:           string;
    pageKey?:               string;
    resolverVersion?:       string;
    decisionPolicyVersion?: string;
    scorePolicyVersion?:    string;
  };
}

/**
 * MetricsMetadata — provenance record for every ResolutionMetrics snapshot.
 *
 * Every snapshot is fully reproducible: given the same ResolutionEvents, the
 * same filters, and the same MetricsEngine version, the output is deterministic.
 * Metadata makes that reproducibility explicit and auditable.
 */
export interface MetricsMetadata {
  computedAt:        number;                        // epoch ms
  sourceEvents:      number;                        // totalEvents from AggregateStats
  aggregationWindow: { start: number; end: number };
  filters:           import('./types').AggregateOptions['filters'];
}

/**
 * ResolutionMetrics — derived by MetricsEngine from AggregateStats.
 *
 * Pure computation — no filesystem access. Includes both counts and rates so
 * consumers can assess statistical confidence (rate of 100% means nothing at
 * totalEvents = 2). Performance metrics carry sampleSize for the same reason.
 *
 * metadata makes every snapshot reproducible and auditable.
 */
export interface ResolutionMetrics {
  metricsSchemaVersion:          number;
  derivedFromEventSchemaVersion: number;
  metadata:                      MetricsMetadata;

  health:      ResolutionHealthMetrics;
  providers:   ProviderMetrics[];
  performance: PerformanceMetrics;
  ambiguity:   AmbiguityMetrics;
}

// ── Phase 5C: Observation & Recommendation types ──────────────────────────────

/**
 * ObservationCategory — which metric dimension this observation describes.
 * Typed so ObservationProviders can be registered per-category.
 */
export type ObservationCategory = 'health' | 'provider' | 'performance' | 'ambiguity';

/**
 * ObservationSeverity — how significant is this observation?
 * info    = normal operating range
 * warning = outside expected range, worth monitoring
 * critical = significantly outside expected range, action recommended
 */
export type ObservationSeverity = 'info' | 'warning' | 'critical';

/**
 * Observation — a fact derived from ResolutionMetrics.
 *
 * An observation STATES WHAT IS TRUE. It never says what to do.
 * Example: "ARIA provider contributed in 62.3% of resolved steps"
 * Not:     "Consider increasing ARIA weight"  ← that is a Recommendation
 */
export interface Observation {
  schemaVersion: number;
  id:            string;              // '<provider>:<metric-key>' — stable identifier
  provider:      string;              // which ObservationProvider emitted this
  category:      ObservationCategory;
  severity:      ObservationSeverity;
  fact:          string;              // human-readable statement of what was observed
  metricKey:     string;              // which ResolutionMetrics field this describes
  numericValue:  number;              // the raw numeric value that triggered this observation
  sampleSize:    number;              // statistical basis — how many events
}

/**
 * Recommendation — an opinion derived from Observation[].
 *
 * A recommendation SUGGESTS AN ACTION. It never states facts.
 * Example: "Consider lowering ambiguityMargin from 10 to 8"
 * Not:     "Ambiguity rate is 38%"  ← that is an Observation
 *
 * Recommendations are NEVER applied automatically.
 * A human (or future Phase 6 engine) decides whether to act.
 */
export interface Recommendation {
  schemaVersion:   number;
  id:              string;              // '<provider>:<action-key>' — stable identifier
  provider:        string;
  observationIds:  string[];            // which Observations led to this recommendation
  suggestion:      string;              // human-readable action to consider
  rationale:       string;             // why this suggestion follows from the observations
  impact:          'low' | 'medium' | 'high';
  targetPolicy?:   string;             // e.g. 'DecisionPolicy.ambiguityMargin'
  targetValue?:    number | string;    // suggested new value, if applicable
}

// ── Phase 6 pre-requisite: PolicyChange ───────────────────────────────────────

/**
 * PolicyChange — the governance artifact for every policy evolution.
 *
 * Created MANUALLY by a human after reviewing Recommendation[].
 * Never created automatically by any engine or provider.
 *
 * Enables before/after metric comparison: filter ResolutionEvents by
 * oldDecisionPolicyVersion vs newDecisionPolicyVersion to measure impact.
 *
 * See ADR-005 for the full governance chain.
 */
export interface PolicyChange {
  id:                        string;   // UUID
  createdAt:                 number;   // epoch ms
  approvedBy:                string;   // human identifier
  approvedAt:                number;   // epoch ms
  rationale:                 string;   // human-written justification

  // Traceability chain: PolicyChange → Recommendations → Observations → Metrics → Events
  basedOnRecommendationIds:  string[];
  basedOnObservationIds:     string[];

  // Version strings must match what is stamped on ResolutionEvent records
  oldDecisionPolicyVersion:  string;
  newDecisionPolicyVersion:  string;
  oldScorePolicyVersion:     string;
  newScorePolicyVersion:     string;

  // Full policy snapshots for audit — what exactly changed
  oldPolicySnapshot:         Partial<ResolutionPolicy>;
  newPolicySnapshot:         Partial<ResolutionPolicy>;
}

export interface ResolutionHealthMetrics {
  totalCount:       number;
  successCount:     number;
  successRate:      number;   // successCount / totalCount
  recoveryCount:    number;
  recoveryRate:     number;
  healingCount:     number;
  healingRate:      number;
  legacyCount:      number;
  legacyRate:       number;
  failureCount:     number;
  failureRate:      number;
}

export interface ProviderMetrics {
  name:                    string;
  appearanceCount:         number;
  contributionFrequency:   number;   // appearanceCount / totalEvents
  avgContribution:         number;   // totalContribution / appearanceCount (0 if never appeared)
}

export interface PerformanceMetrics {
  sampleSize: number;
  avgMs:      number;
  p50Ms:      number;
  p90Ms:      number;
  p99Ms:      number;
}

export interface AmbiguityMetrics {
  totalCount:     number;
  ambiguityCount: number;
  ambiguityRate:  number;   // ambiguityCount / totalCount
  avgGap:         number;   // avg ambiguityGap across AMBIGUOUS events (0 if none)
}

// ── Phase 2: Signal Collection types ─────────────────────────────────────────
// Typed signal entry — matches the shape emitted by content_script collectSignals().
// All fields optional for backward compatibility with pre-Phase-1 recordings.

export interface SignalEntry {
  value:      unknown;   // string | string[] — provider decides
  provider:   string;    // e.g. "ARIA", "Image", "Text"
  confidence: number;    // 0–100
}

export type SignalMap = Record<string, SignalEntry>;

// Provider execution diagnostics — captured by collectSignals() for telemetry.
// Helps answer: which provider crashed? which is slowest? why are signals missing?
export interface SignalCollectionMeta {
  providersExecuted:  number;
  providersSucceeded: number;
  providersFailed:    number;
  durationMs:         number;
}

// ── Self-Healing Locator types ────────────────────────────────────────────────

export interface LocatorAlternative {
  selector:     string;
  selectorType: string;
  confidence:   number;   // 0–100
  wScore?:      number;   // Phase 2: widget pattern match bonus (tiebreaker only, not in 0-100 band)
  // Phase 1c WP-3: canonical '#outer >> #inner' frame path for this alternative.
  // Frame Context Invariant: null ⇔ main frame; absent = unknown (pre-WP-3 entry) —
  // executors fall back to the step/locator iframe context when absent.
  frameChain?:  string | null;
}

export interface HealingProfile {
  tag:                string;
  text:               string | null;
  ariaLabel:          string | null;
  role:               string | null;
  classes:            string[];
  placeholder:        string | null;
  testId:             string | null;
  // Extended fingerprint fields (populated by recorder v5+; optional for backward compat)
  name?:               string | null;  // element name attribute — strong signal for form inputs
  id?:                 string | null;  // stable non-dynamic element id
  type?:               string | null;  // input type attribute (text/email/password etc.)
  dataid?:             string | null;  // custom data-id / dataid attribute
  isShadow?:           boolean;        // true when captured inside a shadow root
  shadowHostSelector?: string | null;  // CSS selector of the nearest shadow host
  parentTag:          string | null;
  parentId:           string | null;
  parentClass:        string | null;
  domDepth:           number;
  siblingIndex:       number;
  capturedAt:         string;
  capturedFrom:       'recorder' | 'prescan' | 'manual';
  widgetRule?:        string | null;
}

export interface HealingStats {
  healCount:      number;
  lastHealedAt:   string | null;
  lastHealedFrom: string | null;
  lastHealedBy:   'auto' | 'approved' | null;
}

// ── Phase 2: Widget Pattern Engine — framework detection payload ──────────────
// Populated by detectFramework() in content_script.js at startRecording().
// Travels with every RecorderEvent and stored on Locator for analytics.
// All flags are performance hints only — rules work correctly when all false.
export interface FrameworkHints {
  angular:         boolean;
  react:           boolean;
  vue:             boolean;
  primeng:         boolean;
  materialAngular: boolean;
  materialReact:   boolean;
  antDesign:       boolean;
  reactFlow:       boolean;
  jquery:          boolean;
  jqueryUi:        boolean;
  knockout:        boolean;
  extjs:           boolean;
  salesforceLwc:   boolean;
  salesforceAura:  boolean;
  sapUi5:          boolean;
  blazor:          boolean;
  aspNetWebForms:  boolean;
  telerik:         boolean;
  syncfusion:      boolean;
  nextJs:          boolean;
  nuxtJs:          boolean;
  unknown:         boolean;   // true when no other flag matched (truly unrecognised platform)
  // MF-02 (Repository Integrity Repair): declared to match the already-committed
  // widgetClassificationEmitter._topFrameworkHint(), which reads these three fields.
  // Additive/optional descriptors (undefined on all existing records) — no behavior change.
  componentName?:  string | null;   // most-specific detected component/tag name
  library?:        string | null;   // detected UI library
  cssFramework?:   string | null;   // detected CSS framework
}

export interface PageModel {
  id:           string;
  projectId:    string;
  pageKey:      string;   // normalised URL pattern e.g. /patients/:id/records
  pageName:     string;
  locatorIds:   string[];
  capturedAt:   string;
  capturedFrom: 'recorder' | 'prescan';
}

export interface HealingProposal {
  id:              string;
  projectId:       string;
  locatorId:       string;
  locatorName:     string;
  scriptId:        string;
  scriptTitle:     string;
  stepOrder:       number;
  oldSelector:     string;
  oldSelectorType: string;
  newSelector:     string;
  newSelectorType: string;
  confidence:      number;
  healedAt:        string;
  status:          'auto-applied' | 'pending-review' | 'approved' | 'approved-temporary' | 'rejected';
  reviewedBy?:     string;
  reviewedAt?:     string;
  screenshotPath?: string;
  usedInRun?:      boolean;   // true = candidate was used to continue execution (non-blocking path)
  // Phase 1c WP-3: canonical frame path of the healed candidate (null ⇔ main frame; absent = pre-WP-3)
  frameChain?:     string | null;
  // Phase 3: proposal source + T4-LLM audit metadata
  source?:  't3' | 't4-llm';       // undefined → treated as 't3' for backwards compat
  t4Meta?: {
    model:                 string;   // e.g. 'claude-haiku-4-5-20251001'
    provider:              string;   // e.g. 'anthropic'
    reasoning:             string;   // LLM's plain-English explanation
    llmConfidence:         number;   // 0–1 self-reported by LLM
    durationMs:            number;   // LLM response time ms
    candidatesConsidered:  number;   // 0–3 T3 candidates sent as context
    pageMatch:             'match' | 'partial';  // 'mismatch' never reaches here
    gateResult: {
      syntaxValid:               boolean;
      interactionTypeCompatible: boolean;
    };
  };
}

export interface Locator {
  id:             string;
  name:           string;           // human-readable alias e.g. "Login Button"
  selector:       string;           // actual CSS/XPath/id
  selectorType:   'css' | 'xpath' | 'id' | 'name' | 'text' | 'testid' | 'role' | 'label' | 'placeholder' | 'nth' | 'last'
                | 'accessibility-id' | 'android-uiautomator' | 'class-chain' | 'resource-id' | 'predicate-string'
                | 'shadow-css';
  pageModule:     string;           // e.g. "Mediation Config - Gateway Type"
  projectId:      string | null;    // scoped to project or global
  description:    string;
  draft?:         boolean;          // true = recorder-created, not yet saved to a script
  createdBy:      string;
  createdAt:      string;
  updatedAt:      string;
  // ── Self-Healing fields (optional — populated by recorder v4+) ────────────
  importanceScore?:  number;               // 0–100 stability rating
  alternatives?:     LocatorAlternative[]; // fallback selectors with confidence scores
  healingProfile?:   HealingProfile;       // element fingerprint for similarity matching
  healingStats?:     HealingStats;         // runtime heal event counters
  pageKey?:          string | null;        // normalised URL at time of recording
  iframeSelector?:   string | null;        // CSS selector for the <iframe> element e.g. 'iframe[src*="input-box"]'
  frameContext?:     string | null;        // iframe selector when locator lives inside iframe e.g. "#flowIframe"
  // ── Name provenance (naming preservation feature) ─────────────────────────
  nameSource?:       'auto' | 'user';      // 'auto' = recorder-generated, 'user' = human-renamed (immutable to recorder)
  updatedBy?:        string;               // last editor username — audit trail, foundation for future optimistic locking
  nlAliases?:        string[];              // SDET-defined NL nicknames for this locator
  // Mobile app locator fields (additive — undefined for all existing web locators)
  platform?:    'web' | 'android' | 'ios';
  appPackage?:  string;
  screenName?:  string;
  // ── Phase 2: Widget Pattern Engine ────────────────────────────────────────
  widgetRule?:     string | null;
  frameworkHints?: FrameworkHints | null;
  // ── Phase 2: Signal Persistence ───────────────────────────────────────────
  // Populated by recorder Phase 1+ only. Undefined on all pre-Phase-1 recordings.
  // No execution code reads these until Phase 3 (Confidence Resolver).
  signals?:             SignalMap             | null;
  signalSchemaVersion?: number               | null;
  signalCollection?:    SignalCollectionMeta | null;
  // ── Phase 2B: Widget Intelligence ─────────────────────────────────────────────
  // Immutable recorder metadata. Never written by execution. Re-recording replaces it.
  // Undefined on all pre-Phase-2B recordings — no migration required.
  widgetEvidence?:     import('../widget/types/widgetEvidence').WidgetEvidence | null;
  widgetModel?:        import('../widget/types/widgetModel').WidgetModel        | null;
  /** Duplicated from widgetModel.modelVersion for fast schema inspection. */
  widgetModelVersion?: number | null;
}

export interface CommonFunction {
  id:          string;
  projectId:   string | null;
  name:        string;           // e.g. "Login as Admin"
  identifier:  string;           // unique per project, alphanumeric + underscore, e.g. "login_user"
  description: string;
  steps:       FunctionStep[];
  createdBy:   string;
  createdAt:   string;
  updatedAt:   string;
}

export interface FunctionStep {
  order:       number;
  keyword:     string;
  // Locator fields — mirror ScriptStep but use 'selector' (not 'locator') for the value
  locatorName: string | null;   // human-readable name, e.g. "Username"
  locatorType: string;          // css | xpath | id | name | testid | role | label | text
  selector:    string | null;   // actual locator value for the chosen type
  description: string;
  // Legacy fields (kept for backward-compatibility with old data)
  detail?:  string;
  value?:   string | null;
}

// ── Test Script ───────────────────────────────────────────────────────────────

export interface TestDataRow {
  value: string;   // actual value used in execution
}

export interface FnStepValue {
  fnStepIdx: number;                                            // index of the function step
  valueMode: 'static' | 'dynamic' | 'commondata' | 'testdata';
  value:     string | null;
  testData:  TestDataRow[];
}

export interface ScriptStep {
  id:            string;
  order:         number;
  keyword:       string;         // e.g. "CLICK", "FILL", "ASSERT TEXT"
  locator:       string | null;  // DOM selector (required when keyword.needsLocator)
  locatorId:     string | null;  // reference to Locator repo entry
  locatorType:   string;         // css | xpath | id | name | text | testid | role | label
  valueMode:     'static' | 'dynamic' | 'commondata' | 'testdata' | 'variable';
  value:         string | null;  // static value, dynamic token, ${cdKey}, fn name, or var name
  testData:      TestDataRow[];  // rows for Test Data (Static) mode
  fnStepValues?: FnStepValue[];  // per-child-step values when keyword = CALL FUNCTION
  description:   string;
  screenshot:    boolean;
  // ── Variable Store (session scope) ────────────────────────────────────────
  storeAs?:      string;         // variable name to save result into e.g. "patientId"
  storeScope?:   'session' | 'global';  // session = current script only; global = shared across suite
  storeSource?:  'text' | 'value' | 'attr' | 'js';  // only for SET VARIABLE keyword
  storeAttrName?: string;        // attribute name when storeSource = 'attr'
  // ── Frame context (set by SWITCH_FRAME steps) ─────────────────────────────
  // When non-null, this step executes inside an iframe. Value is the iframe
  // CSS selector e.g. "#flowIframe". Propagated by recorderParser from
  // RecorderEvent.frameContext and consumed by codegenGenerator + debugger.
  frameContext?:  string | null;  // iframe selector e.g. "#flowIframe", null = top frame
  vrtOptions?:    VrtStepOptions; // ASSERT VISUAL step-level overrides
}

export interface TestScript {
  id:          string;
  projectId:   string;
  tcId:        string;          // auto-generated e.g. "MED-01"
  component:   string;          // categorization e.g. "Login", "Billing"
  subcomponent?: string;        // optional; matches Subcomponent.name at save time
  title:       string;
  description: string;
  tags:        string[];
  priority:    'low' | 'medium' | 'high' | 'critical';
  steps:       ScriptStep[];
  createdBy:   string;
  createdAt:   string;
  modifiedBy:  string;
  modifiedAt:  string;
}

// ── Component / Subcomponent ──────────────────────────────────────────────────

export interface Subcomponent {
  id:   string;
  name: string;
}

export interface ComponentDef {
  id:            string;
  projectId:     string;
  name:          string;
  subcomponents: Subcomponent[];
  createdAt:     string;
}

// ── Common Data ───────────────────────────────────────────────────────────────

export interface CommonData {
  id:          string;
  projectId:   string;
  dataName:    string;   // unique per project+environment
  value:       string;   // stored as enc:<base64> when sensitive=true
  environment: string;   // e.g. "QA", "UAT", "DEV", "PROD"
  moduleType:  'ui' | 'api' | 'shared';  // which module owns this record
  sensitive:   boolean;  // if true: value shown masked in UI, stored encrypted
  createdBy:   string;
  createdAt:   string;
  updatedAt:   string;
}

// ── API Key ───────────────────────────────────────────────────────────────────

export interface ApiKey {
  id:          string;
  name:        string;        // human label e.g. "ADO Pipeline — QA"
  keyHash:     string;        // SHA-256 hex of the raw key — never store raw
  prefix:      string;        // first 8 chars of raw key shown in UI for identification
  projectId:   string | null; // null = all projects
  createdBy:   string;
  createdAt:   string;
  lastUsedAt:  string | null;
  expiresAt:   string | null; // ISO or null = never
}

// ── Test Suite ────────────────────────────────────────────────────────────────

export interface SuiteHookStep {
  order:       number;
  keyword:     string;
  locator:     string;   // raw selector or locator name
  value:       string;
  description: string;
}

export interface OverlayHandler {
  type:   'alert' | 'confirm' | 'prompt' | 'any';  // dialog type to handle
  action: 'accept' | 'dismiss';                     // what to do
  text?:  string;                                   // for prompt: text to type before accepting
}

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

export interface TestSuite {
  id:            string;
  projectId:     string;
  name:          string;
  description:   string;
  scriptIds:     string[];       // ordered list of TestScript IDs
  environmentId: string | null;  // selected environment for execution
  retries:       0 | 1 | 2;     // Playwright --retries flag (0 = disabled)
  browsers:      BrowserName[];  // browsers to run against; defaults to ['chromium']
  beforeEachSteps: SuiteHookStep[];
  afterEachSteps:  SuiteHookStep[];
  fastMode:        boolean;
  fastModeSteps:   SuiteHookStep[];
  overlayHandlers: OverlayHandler[];
  createdBy:     string;
  createdAt:     string;
  modifiedBy:    string;
  modifiedAt:    string;
  flakinessOverrides?: Partial<import('../utils/flakinessEngine').FlakinessConfig>;
  beforeAllApiCollectionId?: string;
  blockOnApiFailure?: boolean;
}

// ── Scheduled Run ─────────────────────────────────────────────────────────────

export interface ScheduledRun {
  id:             string;
  projectId:      string;
  suiteId:        string;
  environmentId:  string;
  cronExpression: string;   // standard 5-field cron: "0 9 * * 1-5"
  label:          string;   // human-readable name e.g. "Weekday regression"
  enabled:        boolean;
  createdBy:      string;
  createdAt:      string;
  lastRunId?:     string;
  lastRunAt?:     string;
}

export interface AuditEntry {
  id:           string;
  userId:       string | null;
  username:     string | null;
  action:       string;           // e.g. "USER_LOGIN", "PROJECT_CREATED", "TC_RUN"
  resourceType: string | null;
  resourceId:   string | null;
  details:      string | null;
  ip:           string | null;
  createdAt:    string;
}

export interface NotificationSettings {
  // Email (SMTP)
  emailEnabled:    boolean;
  smtpHost:        string;
  smtpPort:        number;
  smtpSecure:      boolean;   // true = TLS (port 465), false = STARTTLS (port 587)
  smtpUser:        string;
  smtpPass:        string;
  emailFrom:       string;    // "QA Platform <noreply@company.com>"
  emailTo:         string;    // comma-separated recipient list
  // Slack
  slackEnabled:    boolean;
  slackWebhook:    string;    // incoming webhook URL
  // Microsoft Teams
  teamsEnabled:    boolean;
  teamsWebhook:    string;    // Power Automate / Office 365 connector URL
  // Trigger rules
  notifyOnFailure: boolean;   // send when a suite run has ≥1 failure
  notifyOnSuccess: boolean;   // send when a suite run passes 100%
  notifyOnAlways:  boolean;   // send on every completed run regardless
}

export interface AppSettings {
  sessionTimeoutMinutes: number;
  allowRegistration:     boolean;
  appName:               string;
  maxFailedLogins:       number;
  notifications:         NotificationSettings;
  nlProvider?:           string;   // 'anthropic'|'openai'|'groq'|'gemini'|'ollama'|'compatible'
  nlApiKey?:             string;   // API key for cloud providers (stored server-side only)
  nlModel?:              string;   // model name / tag
  nlBaseUrl?:            string;   // Ollama or compatible endpoint base URL
  // Legacy field — kept for backwards compat, migrated to nlApiKey on first save
  anthropicApiKey?:      string;
  t4LlmConfig?: {
    enabled:    boolean;
    provider:   string;    // NlProviderType
    apiKey?:    string;
    model?:     string;    // default: 'claude-haiku-4-5-20251001' (anthropic) / 'gpt-4o-mini' (openai)
    baseUrl?:   string;
    timeoutMs?: number;    // default: 10000
  };
  // P0 Integration: resolver mode setting — controls Shadow Mode telemetry collection.
  // 'Legacy' (default): resolver never runs. 'Shadow': resolver evaluates alongside legacy
  // execution for telemetry only. 'Resolver': resolver controls execution (post-qualification only).
  resolverMode?: ResolverMode;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  emailEnabled:    false,
  smtpHost:        '',
  smtpPort:        587,
  smtpSecure:      false,
  smtpUser:        '',
  smtpPass:        '',
  emailFrom:       '',
  emailTo:         '',
  slackEnabled:    false,
  slackWebhook:    '',
  teamsEnabled:    false,
  teamsWebhook:    '',
  notifyOnFailure: true,
  notifyOnSuccess: false,
  notifyOnAlways:  false,
};

export const DEFAULT_SETTINGS: AppSettings = {
  sessionTimeoutMinutes: 60,
  allowRegistration:     false,
  appName:               'QA Agent Platform',
  maxFailedLogins:       5,
  notifications:         DEFAULT_NOTIFICATION_SETTINGS,
};

// ── Licensing ─────────────────────────────────────────────────────────────────

// P4-01: Boolean feature keys — can be individually overridden in a .lic file
export type FeatureKey = 'recorder' | 'debugger' | 'scheduler' | 'sso' | 'apiAccess' | 'whiteLabel';

export interface LicensePayload {
  tier:         'starter' | 'team' | 'enterprise' | 'trial';
  orgId:        string;
  orgName:      string;
  seats:        number;        // -1 = unlimited
  maxInstances: number;        // -1 = unlimited; how many machines may activate this key
  expiresAt:    string;        // ISO date string
  machineId?:   string;        // P3-02: signed into .lic — tamper-proof machine binding
  features: {
    recorder:    boolean;
    debugger:    boolean;
    scheduler:   boolean;
    sso:         boolean;
    apiAccess:   boolean;
    whiteLabel:  boolean;
    auditDays:   number;       // -1 = unlimited
    maxProjects: number;       // -1 = unlimited
  };
  // P4-01: Vendor-signed per-feature overrides — applied on top of tier defaults.
  // Enables granting or revoking individual features independent of tier.
  // Only respected in RSA-signed .lic files — HMAC keys cannot carry overrides.
  featureOverrides?: Partial<Record<FeatureKey, boolean>>;
  // P3-08: Enterprise white-label config (optional — Enterprise .lic only)
  whiteLabelConfig?: {
    appName:      string;
    logoUrl?:     string;
    primaryColor?: string;   // CSS hex e.g. "#3b82f6"
  };
}

// ── Jira Defect Filing ───────────────────────────────────────────────

export interface JiraConfig {
  projectKey: string;
  issueType: string;
  defaultPriority: string;
  parentLinkFieldId: string;
  referSSFieldId: string;        // captured for future use; v1 uses /attachments endpoint
  closeTransitionName: string;
  maxAttachmentMB: number;
  baseUrl?: string;              // overrides .env JIRA_BASE_URL when set
  email?: string;                // overrides .env JIRA_EMAIL when set
  apiTokenEnc?: string;          // AES-GCM encrypted token (overrides .env JIRA_API_TOKEN)
  updatedAt: string;
  updatedBy: string;
}

export type DefectAttachmentStatus = 'ok' | 'failed' | 'skipped';

export interface DefectRecord {
  defectKey: string;
  jiraId: string;
  testId: string;
  testName: string;
  suiteId: string;
  suiteName: string;
  environmentId: string;
  environmentName: string;
  projectId: string;
  parentStoryKey: string;
  status: 'open' | 'closed';
  createdAt: string;
  createdBy: string;
  filedFromRunId: string;
  closedAt?: string;
  closedByRunId?: string;
  jiraUrl: string;
  attachments: {
    screenshot?: DefectAttachmentStatus;
    video?: DefectAttachmentStatus;
    trace?: DefectAttachmentStatus;
  };
  comments: Array<{ runId: string; addedAt: string; addedBy: string }>;
}

export interface DefectsRegistry {
  _schemaVersion: 1;
  defects: DefectRecord[];
}

export type DismissCategory =
  | 'script-issue'
  | 'locator-issue'
  | 'flaky'
  | 'data-issue'
  | 'env-issue';

export interface DismissEntry {
  timestamp: string;
  runId: string;
  testId: string;
  testName: string;
  suiteId: string;
  category: DismissCategory;
  dismissedBy: string;
  errorMessage: string;
}

// ── NL Keyword Suggestion ─────────────────────────────────────────────────────

export interface ConfidenceBreakdown {
  verb:    number;   // 0–1
  locator: number;   // 0–1
  value:   number;   // 0–1
}

export interface SuggestedStep {
  keyword:             string | null;
  locatorName:         string | null;
  value:               string | null;
  confidence:          number;
  confidenceBreakdown: ConfidenceBreakdown;
  matched:             boolean;
  source:              'rule' | 'ai';
  originalSentence:    string;
}

export interface NlSuggestResponse {
  version: 'v1';
  steps:   SuggestedStep[];
  meta: {
    provider?:   string;
    durationMs:  number;
    cached:      boolean;
    aiTimedOut?: boolean;
  };
}

export interface NlConfig {
  enabled:             boolean;
  provider:            string;   // NlProviderType from nlProvider.ts
  model:               string;
  baseUrl:             string;
  apiKeyEncrypted:     string;   // AES-GCM via encryptToken() in server.ts
  confidenceThreshold: number;   // default 0.5
  timeoutMs:           number;   // default 3000
}

export interface NlAliasMap {
  [locatorName: string]: string[];   // up to 10 aliases per locator
}

// ── API Testing Module ─────────────────────────────────────────────────────────

export interface ApiVariable {
  key: string;
  value: string;
  sensitive?: boolean;
}

export interface ApiDynamicValue {
  type: 'uuid' | 'timestamp' | 'env' | 'random_int' | 'random_string' | 'faker_name' | 'faker_email' | 'faker_uuid';
  format?: string;
}

export interface ApiAuthConfig {
  type: 'none' | 'bearer' | 'apiKey' | 'basic' | 'oauth2CC';
  bearer?: { token: string };
  apiKey?: { header: string; value: string };
  basic?: { username: string; password: string };
  oauth2CC?: { tokenUrl: string; clientId: string; clientSecret: string; scope?: string };
}

export interface ApiEnvironmentPingResult {
  reachable: boolean;
  statusCode: number | null;
  latencyMs: number;
  testedAt: string;
  error?: string;
}

export interface ApiEnvironment {
  id: string;
  projectId?: string;
  name: string;
  baseUrl: string;
  variables: ApiVariable[];
  authConfig?: ApiAuthConfig;
  description?: string;
  envType?: 'development' | 'staging' | 'production' | 'custom';
  tags?: string[];
  lastPingResult?: ApiEnvironmentPingResult;
}

export interface ApiRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
  url: string;
  headers?: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: unknown;
  bodyType?: 'json' | 'form' | 'raw' | 'none';
  openapiSpecId?: string;
}

export interface ApiAssertion {
  field: string;
  operator: 'eq' | 'neq' | 'equals' | 'notEquals' | 'contains' | 'notContains' | 'startsWith' | 'endsWith' | 'gt' | 'lt' | 'greaterThan' | 'lessThan' | 'greaterThanOrEqual' | 'lessThanOrEqual' | 'exists' | 'notExists' | 'matches' | 'isEmpty' | 'isType' | 'jsonSchemaValid' | 'arrayLengthEquals' | 'arrayLengthGreaterThan' | 'arrayLengthLessThan' | 'arrayNotEmpty' | 'arrayContains';
  expected?: unknown;
  weight?: number;
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'soft';
  message?: string;
}

export interface ApiVariableExtraction {
  name: string;
  source: 'responseBody' | 'responseHeader' | 'statusCode';
  path: string;
  scope: 'step' | 'collection' | 'global';
}

export interface ApiStepExecution {
  retryPolicy?: { maxRetries: number; delayMs: number; retryOn?: number[] };
  idempotent?: boolean;
  timeoutMs?: number;
  preScript?: string;
  postScript?: string;
  variableWritePolicy?: 'merge' | 'replace';
  onFailure?: 'stop' | 'continue' | 'skipDependents';
  teardown?: boolean;
  logLevel?: 'minimal' | 'standard' | 'verbose';
  delayAfterMs?: number;
  condition?: string;
}

// Flow Control — executed after each step by FlowControlEngine
export type FlowRuleAction = '__stop__' | '__continue__' | '__jump__' | '__repeat__';

export interface FlowRuleCondition {
  field: string;       // same field encoding as ApiAssertion.field
  operator: string;    // same operator set as ApiAssertion.operator
  value: string;       // expected value (always string; engine coerces)
}

export interface FlowRule {
  condition?: FlowRuleCondition; // omit = unconditional (always fires)
  action: FlowRuleAction;
  /** For __jump__: target step name. For __repeat__: max repeat count as string. */
  target?: string;
}

export interface ApiTestStep {
  id: string;
  name: string;
  request: ApiRequest;
  assertions: ApiAssertion[];
  extractVariables: ApiVariableExtraction[];
  execution: ApiStepExecution;
  dependsOn: string[];
  group?: string;
  order?: number;
  captureBaseline?: boolean;
  baselineRunId?: string;
  flowRules?: FlowRule[];
}

export interface ApiCollection {
  id: string;
  projectId?: string;
  tenantId?: string;          // governance: optional tenant scoping (Phase D Step 13)
  name: string;
  environmentId: string;
  steps: ApiTestStep[];
  variables: ApiVariable[];
  onFailure: 'stop' | 'continue' | 'skipDependents';
  executionMode: 'sequential' | 'parallel' | 'dag';
  maxConcurrency?: number;
  logLevel?: 'minimal' | 'standard' | 'verbose';
  rateLimit?: { requestsPerSecond: number };
  tags?: string[];
  autoFileDefects?: boolean;
}

export interface ApiAssertionResult {
  assertionIndex: number;
  field: string;
  operator: string;
  passed: boolean;
  actual: unknown;
  expected: unknown;
  message?: string;
  confidenceScore?: number;
}

export interface JsonDiff {
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface BaselineDiff {
  statusChanged: boolean;
  headersAdded: string[];
  headersRemoved: string[];
  bodyDiff: JsonDiff[];
}

export interface ApiResponseSnapshot {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  baselineDiff?: BaselineDiff;
  bodyTruncated: boolean;
  durationMs: number;
  har?: unknown;
}

export interface ApiStepResult {
  stepId: string;
  stepName: string;
  status: 'passed' | 'failed' | 'skipped' | 'error' | 'degraded';
  request: ApiRequest;
  /** Fully resolved request — all {{tokens}} substituted with runtime values. Present from run onwards. */
  resolvedRequest?: { url: string; headers: Record<string, string>; body?: unknown };
  response?: ApiResponseSnapshot;
  assertionResults: ApiAssertionResult[];
  extractedVariables: Record<string, string>;
  durationMs: number;
  contractViolations?: string[];
  error?: string;
  healingProposal?: string;
  isTeardown?: boolean;
  // Data File Runner — set when run was data-driven
  iterationIndex?: number;
  rowIdentifier?: string;
}

export interface ApiCollectionRunResult {
  id: string;
  collectionId: string;
  projectId?: string;
  triggeredBy?: string;
  startedAt: string;
  completedAt: string;
  status: 'passed' | 'failed' | 'error' | 'running';
  stepResults: ApiStepResult[];
  variableContext: Record<string, string>;
  // Data File Runner — populated when run was data-driven
  dataFileId?: string;
  dataFileName?: string;
  iterationCount?: number;
  iterationSummary?: Array<{
    index: number;
    rowIdentifier: string;
    status: 'passed' | 'failed' | 'error' | 'skipped';
    durationMs: number;
  }>;
}

// Data File — saved on server for reuse across collection runs
export interface ApiDataFile {
  id: string;
  name: string;             // user-given label e.g. "Admin Users"
  originalFilename: string; // e.g. "users.csv"
  columns: string[];        // detected column headers
  rowCount: number;
  createdAt: string;
  lastUsedAt?: string;
  projectId: string;
}

// Phase D Step 7 — per-node execution data merged into graph for run overlay
export interface RunGraphNodeResult {
  stepId: string;
  stepName: string;
  status: 'passed' | 'failed' | 'error' | 'skipped' | 'degraded' | 'running' | 'queued' | 'retrying' | 'timed_out' | 'pending';
  durationMs: number | null;
  retryCount: number;
  retryHistory: Array<{
    attempt: number;
    startedAt: string;
    completedAt: string;
    durationMs: number;
    httpStatus?: number;
    error?: string;
    resultStatus: string;
    retriedAfter: boolean;
  }>;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  contractViolations?: string[];
  assertionFailures?: string[];
  isTeardown?: boolean;
}

export interface RunGraphProjection {
  runId: string;
  collectionId: string;
  runStatus: 'passed' | 'failed' | 'error' | 'running';
  startedAt: string;
  completedAt: string;
nodeResults: Record<string, RunGraphNodeResult>;
}
