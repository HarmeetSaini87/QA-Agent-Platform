# Element Resolution Platform — Extension Checklist

> Before any provider is merged, every checkbox in its category must pass.  
> This is the Extension Gate — the maintainability equivalent of the Success Gate.

---

## All Provider Types (Universal)

- [ ] Provider has a unique, descriptive `name` string
- [ ] Provider has a `priority` number that does not collide with an existing provider at the same priority
- [ ] Provider is added to the correct registry array in priority-descending order
- [ ] Provider never throws — all code paths return the correct type or `[]`
- [ ] Provider is independently unit-testable without any other provider present
- [ ] Provider has unit tests covering: normal case, empty/null input, boundary values
- [ ] Provider has a contract test verifying it obeys the registry contract (see Track 1 contract tests)
- [ ] `EXTENSION-GUIDE.md` updated with an example if this is a new provider type
- [ ] `ARCHITECTURE.md` File Index updated if provider lives in a new file

---

## Signal Provider (Recording)

In addition to universal checklist:

- [ ] Uses only standard DOM APIs (`element`, `document`, `window`) — no browser-extension-only APIs
- [ ] Returns `SignalEntry[]` with `{ name, value, confidence }` — no extra fields
- [ ] Returns `[]` for elements where the signal is not applicable (never returns partial data)
- [ ] Is read-only — never modifies the DOM
- [ ] Tested with: element that has the signal, element that lacks it, element with empty value
- [ ] `confidence` value is justified in a comment (what does 0.9 vs 0.5 mean for this signal?)
- [ ] No impact on `EVENT_SCHEMA_VERSION` — confirm with the team before merging if uncertain

---

## Candidate Provider (Execution)

In addition to universal checklist:

- [ ] Does NOT make live DOM queries — uses only data from `ResolverContext` (recorded signals)
- [ ] Imports no Playwright types — phase purity invariant
- [ ] Returns `Candidate[]` with at minimum `{ selector, source, score: 0, evidence: [] }`
- [ ] `source` matches the provider `name` exactly (used in telemetry `winnerSource`)
- [ ] Tested with: signals present, signals absent, malformed signal value
- [ ] No impact on `EVENT_SCHEMA_VERSION` — `winnerSource` is extensible

---

## Scoring Provider (Execution)

In addition to universal checklist:

- [ ] Does NOT mutate the input `candidate` — returns new `ScoreContribution[]`
- [ ] Imports no Playwright types — phase purity invariant
- [ ] Weights are read from `ScorePolicy`, not hardcoded in the provider
- [ ] If a new `ScorePolicy` field is added, it has a sensible default and is documented
- [ ] `ScoreContribution.provider` matches the provider `name` exactly (used in telemetry `providerContributions`)
- [ ] `ScoreContribution.contribution` is positive (additive, not subtractive)
- [ ] Tested with: matching candidate, non-matching candidate, missing signals
- [ ] `METRICS_SCHEMA_VERSION` bump assessment: new provider contributions appear in existing `providerContributionTotals` record — no bump required unless `AggregateStats` shape changes

---

## Recovery Strategy (Execution)

In addition to universal checklist:

- [ ] `canHandle()` is synchronous and cheap — no awaits, no DOM access
- [ ] `canHandle()` returns `false` for all outcomes this strategy cannot handle
- [ ] `recover()` returns `{ recovered: false, strategy: this.name, explanation: '...' }` on all failure paths — never throws
- [ ] `recover()` uses `ctx.page` only (not `ctx.page.context()`, `ctx.page.browser()`)
- [ ] Timeout values are explicit (never relies on Playwright's default infinite wait)
- [ ] Tested with: successful recovery, failed recovery, canHandle returning false
- [ ] ADR impact assessment: if this strategy changes the fundamental recovery model, create or update an ADR

---

## Observation Provider (Intelligence)

In addition to universal checklist:

- [ ] Consumes `ResolutionMetrics` only — does not read `AggregateStats`, NDJSON files, or any I/O
- [ ] Returns `Observation[]` containing facts only — no suggestions, no target values, no policy references
- [ ] Every `Observation.id` is stable across calls: `'<provider>:<metricKey>'`
- [ ] `sampleSize` is populated for every observation (never 0 when `totalCount > 0`)
- [ ] `severity` is justified: `'info'` for normal range, `'warning'` for elevated, `'critical'` for action-required
- [ ] Severity thresholds are documented in the provider code with a rationale comment
- [ ] Returns `[]` when `totalCount === 0` (no statistical basis)
- [ ] Tested with: metrics at each severity threshold boundary, zero-event input
- [ ] `OBSERVATION_SCHEMA_VERSION` bump assessment: new provider does not change `Observation` shape — no bump required

---

## Recommendation Provider (Intelligence)

In addition to universal checklist:

- [ ] Consumes `Observation[]` only — does NOT read `ResolutionMetrics` directly
- [ ] Every emitted `Recommendation.observationIds` is non-empty (enforced at runtime, but must not rely on runtime enforcement)
- [ ] `observationIds` reference observations that are actually likely to be present (cross-reference with which `ObservationProvider` emits them)
- [ ] `suggestion` is an opinion/action — never a factual statement ("Consider X" not "X is Y")
- [ ] `rationale` explains why the observation implies the suggestion
- [ ] `targetPolicy` and `targetValue` are present whenever the suggestion is policy-specific
- [ ] `impact` is justified: `'high'` if ignoring this could cause test failures; `'medium'` if it affects quality; `'low'` if it's optimization
- [ ] Tested with: observations present, observations absent, mixed severity observations
- [ ] `RECOMMENDATION_SCHEMA_VERSION` bump assessment: new provider does not change `Recommendation` shape — no bump required

---

## Reviewer Checklist (PR Review)

For the reviewer approving any provider addition:

- [ ] All applicable checklists above are complete
- [ ] Unit tests run and pass (`npm run test:unit`)
- [ ] TypeScript compiles with no errors (`npx tsc --noEmit`)
- [ ] No existing test is broken by the addition
- [ ] `ARCHITECTURE.md` reflects the new provider if it's listed there
- [ ] No core logic was modified — only registry arrays and new provider files
- [ ] If a new `ScorePolicy` field was added: default value is sensible and documented
- [ ] If a new ADR was added: it follows the existing ADR format
