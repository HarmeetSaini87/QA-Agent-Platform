# Architecture Conformance Checklist
**Scope:** Every Phase 2+ work package (and any Maintenance Fix) must satisfy this before it is considered complete.
**Origin:** Distilled from the Phase 1 lessons learned (`PHASE-1-FINAL-ARCHITECTURE.md` §Lessons). Frozen 2026-07-14.
**How to use:** Copy this list into each WP's plan; a WP does not advance until every box is checked (or a deviation is explicitly approved and recorded).

---

## Governance

- [ ] **No ADR change without explicit approval.** If a WP appears to need an ADR amendment, stop and request it before coding — do not redesign in-flight.
- [ ] **Architecture stays frozen during implementation.** Implement against the approved design; if the design is wrong, escalate — don't quietly evolve it.
- [ ] **Additive public contracts only** (types, exported functions, event schemas, stored-data shapes) unless the change is explicitly versioned and approved. No field removed/renamed on a live contract.

## Design discipline

- [ ] **Reuse before invent.** A new capability must reuse existing abstractions (`frameChain`, `shadowHostChain`, `canonicalizeFrameChain`, `scoreCandidates`, the strategy registry, `buildLocatorExpr`, …) before introducing a parallel mechanism. Delegation over duplication.
- [ ] **One canonical producer per concept.** No second implementation of an existing idea (the WP-6 `shadowHostChain` consolidation is the model — one source of truth, no drift).
- [ ] **Respect layer boundaries.** Recorder observes; generator generates; providers don't rank; scoring doesn't decide; pure components produce knowledge, only persistence boundaries emit telemetry (Recorder Laws 1–8, ADR-002).

## Testing & regression

- [ ] **Baseline tests before production changes.** Pin current behavior first (WP-1/WP-2 model), so any change has a regression tripwire.
- [ ] **Qualification gate green before advancing.** The WP's suites pass; the deterministic regression baseline is unchanged (know your flaky set and isolate it — don't let it mask a real regression).
- [ ] **Behavioral coverage for browser-context code.** Prefer extract-and-execute against mocks over string assertions; do not add a heavyweight browser/DOM dependency without approval.
- [ ] **Every new capability ships with tests in the same WP.** No "tests later."

## Change hygiene

- [ ] **Separate maintenance fixes from planned features.** A defect found during a WP becomes a tracked MF with its own tests and changelog entry — never silently folded into the feature.
- [ ] **Atomic, attributable commits.** Stage only the WP's own hunks; keep unrelated WIP out (hunk-staging). Each commit is independently green and bisectable.
- [ ] **Dependency-correct ordering.** Sequence WPs so every completed package is immediately usable — no intermediate state where produced data can't yet be consumed.

## Honesty

- [ ] **Disclose, don't paper over.** Report build/test state faithfully — a false "green"/"clean" claim is corrected the moment it's found and re-disclosed at each subsequent gate. Known tradeoffs are flagged, not silently resolved.
- [ ] **Deferred items are visible and owned.** Anything not done is named with its owning workstream, not hidden.

---

### Phase 2 entry conditions (from Phase 1 closure — clear these first)

- [ ] Restore a **green tsc build** (13 pre-existing widget/resolver telemetry errors).
- [ ] **Reconcile the working-tree WIP** left unstaged through Phase 1c.
- [ ] Hold the **F-1 / F-2** design discussions (deferred recorder normalization defects).
