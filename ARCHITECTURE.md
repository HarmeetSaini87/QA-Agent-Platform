# Element Resolution Platform — Architecture Document

> **Status**: ASR-Stable (Architecture Stabilization Review passed, Phase 4)  
> **Last updated**: Phase 4 — Resolution Coordinator  
> **Roadmap freeze**: Phases 0–4 are frozen. No changes to these interfaces without an ASR.

---

## Overview

This platform solves a fundamental problem in test automation: elements that move, rename their attributes, or change their structure between recordings and executions. Instead of brittle selector strings, every element is described by a rich set of signals, and every execution attempt is a confidence-scored decision rather than a binary pass/fail.

The architecture has two symmetric pipelines:

```
RECORDING PIPELINE                    EXECUTION PIPELINE
──────────────────                    ──────────────────
Browser interaction                   Test runner step
       ↓                                     ↓
Signal Providers                      Candidate Providers
(collect evidence from DOM)           (generate plausible selectors)
       ↓                                     ↓
Signal Persistence                    Evidence Evaluation
(locators.json + signals)             (score each candidate)
                                             ↓
                                      Decision Engine
                                      (apply policy → outcome)
                                             ↓
                                      Recovery Strategies
                                      (if not RESOLVED)
                                             ↓
                                      Playwright Locator
```

Both pipelines follow the same provider pattern:
- Providers are self-describing (`name`, `priority`, `collect/evaluate`)
- Providers are isolated (failure of one never stops others)
- New framework support = add a provider, never modify core

---

## Phase Map (Frozen: 0–4)

| Phase | Name                    | File(s)                                        | Status  |
|-------|-------------------------|------------------------------------------------|---------|
| 0     | Recorder Stability      | `content_script.js` (Step 7b fix)              | ✅ Done |
| 1     | Signal Collection       | `content_script.js` — `SIGNAL_PROVIDERS`       | ✅ Done |
| 2     | Signal Persistence      | `recorderParser.ts`, `types.ts`                | ✅ Done |
| 3A    | Candidate Generation    | `candidateCollector.ts`                        | ✅ Done |
| 3B    | Evidence Evaluation     | `evidenceEvaluator.ts`                         | ✅ Done |
| 3C    | Decision Engine         | `decisionEngine.ts`                            | ✅ Done |
| 4     | Resolution Coordinator  | `resolutionCoordinator.ts`, `recoveryStrategies.ts` | ✅ Done |

| Phase | Name                    | Status  |
|-------|-------------------------|---------|
| 5     | Resolution Analytics    | Planned |
| 6     | Adaptive Policies       | Planned |
| 7     | Context Collection      | Deferred — telemetry will determine necessity |
| 8     | Universal Fingerprint   | Deferred |
| 9     | Autonomous Evolution    | Deferred |

---

## Data Flow

### Recording

```
User clicks element in browser
       ↓
content_script.js intercepts event
       ↓
_buildSignalCtx(element)         → SignalCtx { element, tagName, document, … }
       ↓
SIGNAL_PROVIDERS.forEach(p)      → each provider.collect(ctx) → SignalEntry[]
       ↓
collectSignals(element)          → { signals: SignalMap, signalCollection: Meta }
       ↓
postStep payload                 → RecorderEvent (sent to platform server)
       ↓
recorderParser.createLocator()   → Locator (written to locators.json with signals)
```

### Execution

```
TestRunner encounters ScriptStep
       ↓
ResolutionCoordinator.resolveElement(CoordinatorContext)
       ↓
if !featureFlags.resolverEnabled → page.locator(locatorRecord.selector)  [legacy]
       ↓
collectCandidates(CandidateContext)    ← Phase 3A: CSS + ARIA + Text + Image
       ↓
evaluateEvidence(candidates, ctx)      ← Phase 3B: ARIA + Image + Text + CSS + Class scorers
       ↓
decide(scored, DecisionPolicy)         ← Phase 3C: policy thresholds → DecisionResult
       ↓
  RESOLVED      → page.locator(winner.selector) → return ResolutionResult
  AMBIGUOUS     → RECOVERY_STRATEGIES
  NOT_FOUND     → RECOVERY_STRATEGIES
  NEEDS_HEALING → RECOVERY_STRATEGIES
       ↓
RecoveryStrategy.canHandle() → .recover() → RecoveryResult
       ↓
ResolutionResult { status, locator, telemetry, explanation }
```

---

## Public Interfaces (Frozen)

### `CoordinatorContext`
```typescript
interface CoordinatorContext {
  page:          Page;           // Playwright — only coordinator + strategies touch this
  step:          ScriptStep;     // the recorded step being executed
  locatorRecord: Locator;        // full locators.json record including signals
  policy:        ResolutionPolicy;
}
```

### `ResolutionPolicy`
```typescript
interface ResolutionPolicy {
  decision:     DecisionPolicy;   // when do we trust a candidate?
  score:        ScorePolicy;      // how much is each signal worth?
  featureFlags: FeatureFlags;     // which capabilities are enabled?
}

interface FeatureFlags {
  resolverEnabled:  boolean;   // false = legacy page.locator() path
  telemetryEnabled: boolean;   // emit ResolutionTelemetry on every call
  recoveryEnabled:  boolean;   // run RecoveryStrategies when not RESOLVED
}
```

### `DecisionPolicy`
```typescript
interface DecisionPolicy {
  winnerThreshold:              number;   // min score to win (default 70)
  ambiguityMargin:              number;   // min gap between top-2 (default 10)
  minimumConfidence:            number;   // floor for even considering winner (default 40)
  allowSingleCandidateShortcut: boolean;  // skip margin check for single candidate
}
```

### `ScorePolicy`
```typescript
interface ScorePolicy {
  ariaExact:        number;  // default 40
  ariaPartial:      number;  // default 15
  textExact:        number;  // default 30
  textPartial:      number;  // default 10
  imgAlt:           number;  // default 20
  classToken:       number;  // default 8
  primarySelector:  number;  // default 25
  roleMatch:        number;  // default 12
}
```

### `ResolutionResult`
```typescript
interface ResolutionResult {
  status:            string;              // 'RESOLVED' | 'RESOLVED_VIA_*' | 'FAILED_*'
  locator?:          PlaywrightLocator;   // ready to use; absent on failure
  telemetry:         ResolutionTelemetry; // always present
  recoveryStrategy?: string;
  explanation:       string;
}
```

### `ResolutionTelemetry`
```typescript
interface ResolutionTelemetry {
  stepId:         string;
  locatorId:      string | null;
  status:         string;
  winnerSelector: string | null;
  winnerSource:   string | null;  // 'CSS' | 'ARIA' | 'Text' | 'Image' | strategy name
  score:          number | null;
  candidateCount: number;
  recoveryUsed:   string | null;
  pipelineStage:  string;         // 'Decision' | 'PipelineRetryStrategy' | 'HealingStrategy'
  durationMs:     number;
}
```

---

## Provider Contracts

### Signal Provider (Recording, Phase 1)
```typescript
interface SignalProvider {
  name:       string;
  priority:   number;
  collect(ctx: SignalCtx): SignalEntry[];
}
// ctx = { element, tagName, document, window, isShadow, parent }
// Returns array of { name, value, confidence } signals
// Must never throw — isolated in try/catch
```

Current providers (priority descending):
| Provider | Priority | Signal captured |
|----------|----------|-----------------|
| ARIA     | 100      | `ariaLabel`, `ariaLabelledbyText`, `role` |
| Image    | 80       | `imgAlt` |
| SVG      | 75       | `svgTitle`, `svgAriaLabel` |
| Form     | 70       | `placeholder`, `name`, `type`, `id` |
| Text     | 50       | `innerText`, `textContent` |
| Class    | 30       | `classTokens` (filtered, no dynamic suffixes) |

### Candidate Provider (Execution, Phase 3A)
```typescript
interface CandidateProvider {
  name:     string;
  priority: number;
  collect(ctx: ResolverContext): Candidate[];
}
// ctx = { primarySelector, selectorType, signals, pageKey, eventType }
// Returns Candidate[] with selector strings — no live DOM queries
// Must never throw
```

### Scoring Provider (Execution, Phase 3B)
```typescript
interface ScoringProvider {
  name:     string;
  priority: number;
  evaluate(candidate: Candidate, ctx: ResolverContext, policy: ScorePolicy): ScoreContribution[];
}
// Returns ScoreContribution[] — additive evidence, not percentages
// Weights come from ScorePolicy, not from providers
// Must never throw
```

### Recovery Strategy (Execution, Phase 4)
```typescript
interface RecoveryStrategy {
  name:     string;
  priority: number;
  canHandle(decision: DecisionResult, ctx: CoordinatorContext): boolean;
  recover(decision: DecisionResult, ctx: CoordinatorContext): Promise<RecoveryResult>;
}
// canHandle() gates applicability — strategies self-report
// recover() is called only when canHandle() returns true
// Must never throw — isolated in try/catch by coordinator
```

Current strategies (priority descending):
| Strategy              | Priority | Trigger | Mechanism |
|-----------------------|----------|---------|-----------|
| PipelineRetryStrategy | 100      | AMBIGUOUS, NEEDS_HEALING | Wait 600ms, re-run full pipeline |
| HealingStrategy       | 80       | healingProfile present   | T3 DOM-similarity (healingEngine.ts) |

---

## Decision Engine — Outcome Map

```
candidates.length === 0                     → NOT_FOUND
topScore < minimumConfidence (40)           → NEEDS_HEALING   (too weak)
length === 1 && shortcutAllowed             → RESOLVED
separation ≤ ambiguityMargin (10)           → AMBIGUOUS       (can't distinguish)
topScore < winnerThreshold (70)             → NEEDS_HEALING   (above floor, below safe)
                                            → RESOLVED ✓
```

The Decision Engine is the **only** component permitted to select a winning candidate.

---

## Healing Tier Mapping

The existing T1–T4 tiers map into the new architecture without replacement:

| Old Tier | New Location | Mechanism |
|----------|-------------|-----------|
| T1 Primary selector | Phase 3A `CSSCandidateProvider` | First candidate generated |
| T2 Alternatives | Phase 3A `CSSCandidateProvider` + signals | `alternatives[]` from locators.json inform scoring |
| T3 DOM similarity | `HealingStrategy.recover()` | Wraps `healingEngine.scoreCandidates()` unchanged |
| T4 LLM | Future `LLMStrategy` in RECOVERY_STRATEGIES | Will wrap `t4HealEngine.ts` unchanged |

**T2 and T3 are not replaced. They are promoted to first-class recovery plugins.**

---

## Architecture Invariants

These rules may never be violated without an Architecture Stabilization Review:

1. **Provider isolation**: Every provider runs in a try/catch. One provider's failure must never stop the pipeline.
2. **Phase purity**: Phases 3A, 3B, 3C are pure functions. They import no Playwright types. They are unit-testable without a browser.
3. **Single winner selector**: The Decision Engine is the **only** component that selects a winning candidate.
4. **Healing is last resort**: Healing (T3/T4) is a Recovery Strategy, not the primary execution path.
5. **Coordinator orchestrates only**: `ResolutionCoordinator` never generates candidates, scores evidence, makes decisions, or heals. It only routes.
6. **No framework conditionals in core**: `if (Angular) { … }` belongs in a provider, never in core pipeline code.
7. **Signals are read-only at execution time**: The execution pipeline reads `locatorRecord.signals`; it never mutates them.
8. **Legacy path is always available**: `featureFlags.resolverEnabled = false` must always return raw `page.locator()` behaviour.

---

## Extension Points

To add support for a new framework (React, Vue, AG Grid, etc.):
- **Recording**: Add a `SignalProvider` to `SIGNAL_PROVIDERS` in `content_script.js`
- **Execution**: Add a `CandidateProvider` to `CANDIDATE_PROVIDERS` in `candidateCollector.ts`
- **Scoring**: Add a `ScoringProvider` to `SCORING_PROVIDERS` in `evidenceEvaluator.ts`
- **Recovery**: Add a `RecoveryStrategy` to `RECOVERY_STRATEGIES` in `recoveryStrategies.ts`

Never modify the coordinator, decision engine, or existing providers to add framework-specific logic.

---

## Two Subsystems

The platform has two independent subsystems with a clean boundary between them:

```
╔══════════════════════════════════════╗   ╔══════════════════════════════════════╗
║       EXECUTION PLATFORM             ║   ║       TELEMETRY PLATFORM             ║
║                                      ║   ║                                      ║
║  Signal Providers (recording)        ║   ║  TelemetryEmitter                    ║
║  Candidate Providers                 ║   ║         ↓                            ║
║  Scoring Providers                   ║   ║  PersistingTelemetryEmitter           ║
║  Decision Engine                     ║   ║  (transform: Telemetry → Event)      ║
║  Recovery Strategies                 ║   ║         ↓                            ║
║         ↓                            ║   ║  TelemetrySink                       ║
║  ResolutionCoordinator               ║   ║  (NDJSONSink | MemorySink | future)  ║
║         ↓                            ║   ║         ↓                            ║
║  ResolutionResult                    ║   ║  ResolutionEvent (NDJSON)            ║
║  ResolutionTelemetry (runtime) ──────╬───╣         ↓                            ║
║                                      ║   ║  ResolutionAggregator (Phase 5B)     ║
╚══════════════════════════════════════╝   ║         ↓                            ║
                                           ║  AggregateStats                      ║
                                           ║         ↓                            ║
                                           ║  ObservationEngine (Phase 5C)        ║
                                           ║  RecommendationEngine (Phase 5C)     ║
                                           ╚══════════════════════════════════════╝
```

**Boundary rule**: `ResolutionTelemetry` (runtime, operational, ephemeral) crosses the
boundary via `PersistingTelemetryEmitter`, which transforms it into `ResolutionEvent`
(analytical, persisted, versioned). Nothing else crosses this boundary.

### Telemetry Platform — Type Distinction

| Type | Context | Lifetime | Purpose |
|------|---------|----------|---------|
| `ResolutionTelemetry` | Runtime | Ephemeral | Pass result metadata to caller |
| `ResolutionEvent` | Analytical | Persisted | Aggregation, insights, policy comparison |

Every `ResolutionEvent` carries `resolverVersion`, `decisionPolicyVersion`, `scorePolicyVersion`
so events from before and after a policy change can be distinguished and compared.

### Telemetry Storage Layout

```
data/telemetry/
  resolution/
    2026/07/2026-07-08.ndjson    ← one line per event, append-only
    2026/07/2026-07-09.ndjson
  healing/          ← future
  recorder/         ← future
  execution/        ← future
```

### TelemetrySink Contract

```typescript
interface TelemetrySink {
  persist(event: ResolutionEvent): Promise<void>;
}
```

| Sink | Phase | Purpose |
|------|-------|---------|
| `NDJSONSink` | 5A | Production — append-only NDJSON files |
| `MemorySink` | 5A | Tests — in-memory accumulation |
| `SQLiteSink` | Future | If aggregation patterns justify indexed queries |
| `CloudSink` | Future | Remote telemetry ingestion |

### Phase 5C — Observations vs Recommendations

These are different. Do not mix them.

```
AggregateStats
    ↓
ObservationEngine     → Observations (facts: "ARIA contributed in 1.2% of runs")
    ↓
RecommendationEngine  → Recommendations (opinions: "Consider lowering ariaExact weight")
```

Recommendations are never applied automatically. A human (or future Phase 6 engine)
decides what to do with them.

---

## File Index

| File | Phase | Role |
|------|-------|------|
| `recorder-extension/content_script.js` | 0–2 | Signal collection in browser during recording |
| `src/data/types.ts` | 2, 4, 5A | Shared data model: `Locator`, `SignalMap`, `ResolutionPolicy`, `ResolutionTelemetry`, `ResolutionEvent` |
| `src/utils/recorderParser.ts` | 2 | Parses recorder events, persists signals to locators.json |
| `src/utils/candidateCollector.ts` | 3A | Candidate generation from stored signals |
| `src/utils/evidenceEvaluator.ts` | 3B | Evidence scoring with ScorePolicy (non-mutating) |
| `src/utils/decisionEngine.ts` | 3C | Policy-driven outcome: RESOLVED / AMBIGUOUS / NOT_FOUND / NEEDS_HEALING |
| `src/utils/recoveryStrategies.ts` | 4 | PipelineRetryStrategy + HealingStrategy registry |
| `src/utils/resolutionCoordinator.ts` | 4 | Single public API: `resolveElement()` |
| `src/utils/telemetrySink.ts` | 5A | `TelemetrySink` interface + `NDJSONSink` + `MemorySink` |
| `src/utils/persistingTelemetryEmitter.ts` | 5A | Transforms `ResolutionTelemetry` → `ResolutionEvent`, delegates to sink |
| `src/utils/healingEngine.ts` | T3 | DOM similarity scoring (unchanged, wrapped by HealingStrategy) |
| `src/utils/t4HealEngine.ts` | T4 | LLM healing (unchanged, future LLMStrategy wrapper) |
