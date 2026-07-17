# Architecture Conformance Checklist
**Scope:** Every Phase 2+ work package (and any Maintenance Fix) must satisfy this before it is considered complete.
**Origin:** Distilled from the Phase 1 lessons learned (`PHASE-1-FINAL-ARCHITECTURE.md` §Lessons). Frozen 2026-07-14.
**How to use:** Copy this list into each WP's plan; a WP does not advance until every box is checked (or a deviation is explicitly approved and recorded).

---

## Governance

- [ ] **No ADR change without explicit approval.** If a WP appears to need an ADR amendment, stop and request it before coding — do not redesign in-flight.
- [ ] **Architecture stays frozen during implementation.** Implement against the approved design; if the design is wrong, escalate — don't quietly evolve it.
- [ ] **Additive public contracts only** (types, exported functions, event schemas, stored-data shapes) unless the change is explicitly versioned and approved. No field removed/renamed on a live contract.

## Architectural laws (permanent — apply to all operational/telemetry work)

- [ ] **Operational Correlation Law** (frozen 2026-07-15, PR-3). Every operational event MUST be correlatable through **`locatorId`** — the Locator repository is the canonical cross-boundary correlation spine. Execution-specific producers MAY additionally provide `operationId` / `stepId` / `pageKey`, but `locatorId` remains the canonical correlation identity. New producers join here; no event is emitted that cannot be correlated by `locatorId`.
- [ ] **Partitioning Law** (frozen 2026-07-16, PR-3 addendum). Operational datasets are partitioned by **`occurredAt`**, never `persistedAt` — a partition answers *"what happened on day X"*, not *"what was flushed on day X"*. Correlated events must stay co-located: partitioning on write time splits one logical operation across partitions whenever a producer buffers or flushes late. Any new sink, index, or archive tier keys its partitions on `occurredAt`.
- [ ] **Payload Authority Law** (frozen 2026-07-16, WP-O4). The **payload is authoritative; the envelope is never the source of truth.** Envelope correlation fields (`locatorId`, `operationId`, `stepId`, `pageKey`) **duplicate** payload data — they never move or replace it. Every payload must remain a complete, standalone producer record that is readable without the envelope. Corollary — **producer neutrality**: the Operational Platform wraps, correlates and persists, and does nothing else. A payload read back off disk is byte-identical to what the producer emitted: no rewriting, no defaulting, no coercion of nulls, and **no filtering to a known schema** (unknown/future payload fields must survive, so producers can evolve without the platform releasing). Pinned by RP-5xx.
- [ ] **Derived Artifact Law** (frozen 2026-07-16, WP-O6). The **Operational Index is a derived artifact.** It must always be rebuildable from the NDJSON streams alone, and is never the source of truth. The streams are authoritative and append-only; the index may be deleted and reconstructed at any time with no loss. Nothing may write operational state that exists *only* in the index. Applies equally to any future analytics/aggregation tier.

## Design discipline

- [ ] **Reuse before invent.** A new capability must reuse existing abstractions (`frameChain`, `shadowHostChain`, `canonicalizeFrameChain`, `scoreCandidates`, the strategy registry, `buildLocatorExpr`, …) before introducing a parallel mechanism. Delegation over duplication.
- [ ] **One canonical producer per concept.** No second implementation of an existing idea (the WP-6 `shadowHostChain` consolidation is the model — one source of truth, no drift).
- [ ] **Respect layer boundaries.** Recorder observes; generator generates; providers don't rank; scoring doesn't decide; pure components produce knowledge, only persistence boundaries emit telemetry (Recorder Laws 1–8, ADR-002).

## Testing & regression

- [ ] **Baseline tests before production changes.** Pin current behavior first (WP-1/WP-2 model), so any change has a regression tripwire.
- [ ] **Regression evidence rule** (frozen 2026-07-16). Regression evidence is exactly these four, all required:
  1. The WP's own suite is green (and stable — run it repeatedly; a pass that only happens sometimes is not a pass).
  2. The **directly affected** suites are **identical** before and after — same tests, same result, measured by name.
  3. `tsc` is clean (0 errors).
  4. Producer-neutrality / architectural invariants are green.

  **The total failure count is NOT a regression gate — do not report it as one.** Measured 2026-07-16 on this repo: two runs of *identical code* both reported 65 failures, but only **37 were the same tests** — 28 rotated between runs. Equal counts do not prove equal membership, so an unchanged total can hide a real regression behind an equal-sized flake, and a changed total can look like a regression that is only noise. Compare failing test **names** in the affected suites, never the tally.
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

### Execution Mode — Track A operational evidence (added 2026-07-15)

- [ ] **Engineering is complete for Track A entry.** The remaining prerequisites (assign a tester, provision a real AUT, complete PR-4) are organizational, not implementation. Do not manufacture engineering work to "prepare" — the readiness gate is people/access.
- [ ] **Evidence-response discipline.** When W0 Track 3 exposes gaps, the response is **operational evidence → Maintenance Fix → qualification → continue W0** — NOT evidence → new architecture. First real evidence is for logging and MFs, not redesign. New capability still requires *Evidence Before Intelligence* AND passing qualification.
- [ ] **No fixing during validation** unless a critical blocker. Issues found during W0 are logged as evidence for future work, not patched mid-run (patching mid-validation corrupts the dataset).

### Repository canonicalization (added 2026-07-15, from PR-2B)

- [ ] **Repository Canonical** — a clean `git clone` (no working-tree WIP, no ignored files, no workspace state) must: (1) **build** (tsc = 0), and (2) **every tracked bounded context passes its own qualification suite.** "My workspace builds" is not "the repository is healthy." Verify by cloning into an empty dir, `npm ci`, build, run the tracked contexts' suites.
- [ ] **Repository Canonicalization Rule** — when tracking untracked artifacts, complete **one bounded context** at a time (its production code + tests + governance + integration). Never partially canonicalize two. A context with code+tests but missing integration is internally inconsistent.
- [ ] **Governance is version-controlled** — ADRs and product governance docs (`docs/reliability/**`, `docs/superpowers/specs/**`) are tracked by default and must never depend on `git add -f`. Governance that requires forcing silently drifts out of git.

### Phase 2 entry conditions (from Phase 1 closure — clear these first)

- [x] Restore a **green tsc build** — ✅ MF-02 (`b4e32ee`) fixed the 13 type errors; PR-2B canonicalized the untracked subsystem so a clean clone builds (331/331 tests). *Discovery: the "13 errors" were the tip; the real issue was an entire untracked Widget subsystem.*
- [ ] **Reconcile the remaining working-tree WIP** — Widget context canonicalized (PR-2Ba). Still deferred: `resolverMode` (Resolver context), `codegenGenerator`/`telemetrySink`/`run-spawner`, page-models, resolver docs. Each is its own bounded-context canonicalization.
- [ ] Hold the **F-1 / F-2** design discussions (deferred recorder normalization defects).
