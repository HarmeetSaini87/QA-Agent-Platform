# PR-2B — Canonical Repository Verification (Evidence)
**Status:** ✅ PASS — repository is Canonical (strengthened definition)
**Date:** 2026-07-15
**Method:** Clone HEAD into a completely empty directory (no working-tree WIP, no ignored files, no IDE/workspace state), then build and run the tracked bounded-context qualification suites using only tracked files.

---

## 1. Strengthened definition of "Canonical" (governance decision, 2026-07-15)

> A repository is **Canonical** only when, from a clean `git clone`:
> 1. **it builds** (tsc = 0), and
> 2. **every tracked bounded context passes its own qualification suite.**
>
> (Not necessarily the entire repository — the tracked contexts pass *their own* suites. Live-server/environment-dependent tests are excluded from this bar.)

This replaces the weaker "clean clone builds." It was adopted after PR-2Bb: a clean clone *built* but the Widget context's tests *failed*, because its recorder-integration layer was uncommitted — a build-green-but-internally-inconsistent bounded context.

## 2. Verification procedure (reproducible)

```
git clone <repo> <empty-dir>          # HEAD = b39f22a (PR-2Ba)
cd <empty-dir>
npm ci                                 # 912 packages, ~40s, tracked deps only
npx tsc --noEmit                       # build
npx vitest run src/widget <phase1c suites>   # bounded-context qualification
```

## 3. Results

| Check | Result |
|---|---|
| Clean clone HEAD | `b39f22a` (PR-2Ba) |
| L1/L2 files present in clone (were untracked pre-PR-2B) | ✅ yes |
| WIP absent in clone (`resolverMode` etc. not present) | ✅ confirmed |
| `npm ci` | ✅ 912 packages, 40s |
| **Build — `tsc --noEmit`** | ✅ **0 errors** |
| **Widget bounded context** | ✅ **143 / 143** |
| **Element Reliability (Phase 1c) suites** | ✅ **188 / 188** |
| **Total from clean clone** | ✅ **331 / 331 (16 files)** |

## 4. Canonicalization commit trail

| Commit | Scope |
|---|---|
| `b4e32ee` MF-02 | Type-surface repair (`shadowComparison`, `FrameworkHints` fields + re-export) |
| `da2444a` PR-2B | Track Widget subsystem (L1) + tests (L2) + runtime adapters (`shadowBridge`, `llmClient`) |
| `4f73b0d` PR-2B | Track governance (L3: ADR-001/002, W0 reports, specs) + `.gitignore` policy fix |
| `b39f22a` PR-2Ba | Complete the Widget bounded context: recorder integration + `Locator.widget*` fields |

## 5. What remains deliberately un-canonicalized (separate reconciliation)

These are NOT part of the Widget bounded context and remain uncommitted WIP for a future decision (they do not affect the clean-clone build or the Widget/Phase-1c qualification):

- `types.ts` — `AppSettings.resolverMode` (Resolver / M4 Shadow Mode context)
- `codegenGenerator.ts`, `telemetrySink.ts`, `run-spawner.ts` (WIP hunks)
- `data/page-models/*`, `docs/resolver/*` (WIP)

**Repository Canonicalization Rule (adopted):** complete ONE bounded context per canonicalization; never partially canonicalize two. The Resolver-context WIP (`resolverMode` etc.) is its own canonicalization, gated on its own bounded-context verification.

## 6. PR-1 status

**PR-1 (Repository Integrity) — ✅ COMPLETE.** Acceptance criterion met under the strengthened definition: a clean clone builds and every tracked bounded context passes its own qualification suite (331/331). The Platform Readiness Sprint may proceed to PR-3 (telemetry schema).
