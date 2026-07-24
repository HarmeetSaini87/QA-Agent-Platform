# Operational Platform — Current Status & Handoff
**Updated:** 2026-07-17 · **Branch:** `phase0-heal-safety` · **All commits LOCAL** (origin exists, no upstream, never pushed)

## Where we are

`✅ O1 → ✅ O2 → ✅ O2.5 → ✅ O3 → ✅ MF-03 → ✅ O4 → ✅ O6 → ✅ O7 → ✅ O8 → ✅ O9 → **W0 Track 3 next**`

Full order: ✅ O7 (Analytics APIs) → ✅ O8 (Dashboard Shell) → ✅ O9 (Policy Skeleton) → W0 Track 3 → O5 (Widget wiring, deferred post-W0 per ADR-002).

| Commit | WP |
|---|---|
| `3fd0ddb` | O1 — envelope contract + dataset validator |
| `333bde1` | O2 — OperationalSink + producer-routed NDJSON sink |
| `b0fd689` | O2.5 — UUID v7 generator + canonical envelope factory |
| `6abc274` | O3 — Healing producer wired |
| `47531e4` | CLAUDE.md governance split (25.4k → 3.4k tokens) |
| `9121023` | MF-03 — telemetry sink durability/order fix |
| `2cb6cc0` | O4 — Resolver producer wired |
| `52cf341` | Resolver skip KPI + 3 architectural rules frozen |
| `c6d9ff4` | O6 — Operational Index |
| `abe3286` | O7 — Analytics Backend APIs |
| `855578a` | O8 — Dashboard Shell (Operational Reliability panel) |
| `8e2d0b3` | O9 — Policy Engine skeleton (evaluate → decision, empty registry) |

**State:** `src/operational` 233/233 green (×2 runs); WP-O9 policy suite 10/10 green (×2), full `tsc` (`npm run build`) 0. UI: `modules.js` rebuilt, `node --check` clean, route probe 401 (registered+auth).

**WP-O9 shape:** pure policy harness in `src/operational/policy/` — the operational analog of the Resolver ADR-005 chain (Metrics→Observations→Recommendations→PolicyChange). Ships EMPTY: `policyTypes.ts` (PolicyContext = index + events snapshot; PolicyDecision = structured, cite-your-basis, `proposal` never auto-applied; PolicyRule; PolicyEvaluation), `policyEngine.ts` (`evaluatePolicies(ctx, rules=POLICY_RULES)` — pure, priority-sorted, per-rule try/catch isolation, basis-required invariant drops uncited decisions, deterministic order; `makePolicyContext(index)` pure builder), `policyRules.ts` (`POLICY_RULES = []`). Empty registry → `NO_OP`, never a throw — mirrors an empty RecommendationProvider registry. Reuses `decisionEngine.decide()` (pure evaluate→decision) + `recommendationEngine` (registry, isolation, cite-your-basis). **OUT until first rule (deferred, not skipped):** no service/disk loader, no HTTP route, no UI — added when a rule with W0 telemetry justifies it. Engine untouched; zero existing files modified. Tests `PE-1xx..6xx`, 10/10.

**WP-O9 frozen invariants (review-ratified 2026-07-23).** The reviewer accepted O9 and froze its contract — future rules extend the registry, never the engine:
- **Engine contract frozen** — pure evaluation, deterministic, priority ordering, per-rule isolation, basis-required, empty registry → `NO_OP`. A new rule must not alter any of these.
- **No placeholder/example rules** — `POLICY_RULES = []` stays empty. The first rule is introduced only *after* W0 operational evidence exists.
- **`PolicyContext` input contract frozen** (`OperationalIndex` + event snapshot). Future additions additive only.
- **`PolicyDecision` is a proposal, permanently** — never auto-applied, basis always required. A downstream execution system may *consume* decisions later, but `PolicyEngine` never executes actions.
- **No exposure until a rule exists** — no loader, no API, no UI until at least one production-quality rule ships.

**W0 entry blocker (measured 2026-07-23):** `data/operational/` does not exist — **no producer has emitted real evidence yet**. W0 validates against *real* data (no synthetic fixtures), so W0.1 requires driving real executions on the live platform (Healing + Resolver producers) before any correlation/metrics/analytics validation can run. This needs the running platform (port 3003, user-managed) to produce NDJSON — it is not a code-only task.

**WP-O8 shape:** frontend-only presentation shell — new nav item **"Operational Reliability"** (`data-tab="operational"`, `panel-operational`) with three sub-views: **Healing**, **Resolver**, **Locator Correlation** (the cross-producer `locator-health` endpoint, renamed in-UI to avoid colliding with the live per-project "Locator & Healing" panel). Controller `src/ui/public/js/37-operational.js` fetches + renders only — no aggregation/cache/polling. Not project-scoped (global streams). Wiring: `08-tab-switch.js` dispatch + dropdown-hide, `app.js` title map, `concat-modules.js` manifest, `modules.js` regenerated. Zero `.ts` touched. Empty streams → empty states everywhere until W0 producers emit.

**WP-O7 shape (deviates from spec §39 on purpose):** endpoints are `healing` + `resolver` + `locator-health` under **`/api/operational/analytics/*`** (NOT `/api/analytics/*` — already owned by ui-exec analytics + Phase E; a bare `locator-health` would collide with the live `/api/locator-health` on a different source). Spec's `widgets`/`frameworks` are deferred WITH the widget producer (WP-O5). Pure compute fns take `IndexedEvent[]` and read producer dims only via `extractSecondaryKeys` (Payload Authority Law); the service rebuilds the index per request (no cache — Derived Artifact Law). Shared limit clamp in `analyticsShared.ts` (negative-limit `slice(0,-1)` trap closed). WP-O6 unmodified.

## Architecture (built, frozen)

```
Healing (run-spawner attachHealEvents) ─┐
Resolver (PersistingTelemetryEmitter)  ─┼─ additive fire-and-forget emit
Widget (WP-O5, deferred)               ─┘
        ↓  makeOperationalEnvelope()  (stamps envelopeVersion/eventId v7/persistedAt)
        ↓  NDJSONOperationalSink       (validates → routes by envelope.producer → sync write)
   data/operational/<producer>/<YYYY>/<MM>/<YYYY-MM-DD>.ndjson   [gitignored]
        ↓  loadOperationalEvents() → buildOperationalIndex()
   Operational Index (read-only, rebuildable)  →  WP-O7 Analytics
```

## Laws in force (conformance checklist)

- **Operational Correlation Law** — every event correlates via `locatorId`. No locatorId, no event.
- **Partitioning Law** — partition on `occurredAt`, never `persistedAt`.
- **Payload Authority Law** — payload authoritative; envelope never source of truth. Correlation fields *duplicate* payload data, never move it. Producer neutrality: wrap, correlate, persist — nothing else. Unknown payload fields must survive (RP-505 permanent).
- **Derived Artifact Law** — the Index is derived, always rebuildable from NDJSON, never source of truth.
- **Regression evidence rule** — evidence = (1) WP suite green+stable, (2) directly affected suites identical **by name**, (3) tsc 0, (4) invariants green. **Total failure count is NOT a gate** — measured: two runs of identical code both showed 65 failures but only 37 were the same tests; 28 rotate.

## Key decisions

- **One producer-routed sink**, not three — the envelope chooses its stream; mismatch unrepresentable.
- **Validate-on-write** — invalid records never reach disk.
- **Sink is fully synchronous** (`mkdirSync` + `appendFileSync`) — an `await` reopens the shutdown race AND lets un-awaited batches reorder. Pinned by OS-105 / TS-1xx / TS-2xx.
- **`uuidV7()` is local** to `src/operational/` — `uuid@9` has no v7; `crypto.randomUUID()` is v4 and our own validator rejects it. Did not major-bump a dep shared by every `api-*` module.
- **Resolver null `locatorId` → skipped at producer, counted.** `resolverSkipCount/EmitCount/SkipRate` = Operational KPI. Big rate at W0 = evidence the Law needs an ADR.
- **Index secondary keys via per-producer extractor registry** — index core never learns a payload shape. `registerDefaultExtractors()` is explicit, not an import side-effect. No widget extractor (O5 deferred).

## Gotchas

- **Engine FROZEN.** Additive emit only, at existing persistence boundaries. Never touch engine algorithms.
- **Parked WIP — do NOT pull in:** `resolverMode` / `RESOLVER_MODE` across `src/ui/helpers/run-spawner.ts`, `src/data/types.ts`, `src/utils/codegenGenerator.ts`. Separate Resolver-context canonicalization. Use hunk surgery (`git diff` → filter hunks → `git apply --cached`).
- **Never touch prod** (`e:\AI Agent\qa-agent-platform`) unless user says "promote".
- Every WP: additive, tests-first, tsc 0, `locatorId` mandatory, reuse before invent.

## Open workstreams (separate — do NOT mix into Operational Platform)

- **PR-G1 — Repository Documentation Canonicalization.** `.gitignore:56 docs/*` silently swallowed new docs; `CLAUDE.md` (tracked) would have pointed at files absent from any clone. Fixed for the 6 docs it references. Still open: `SDET_GUIDE.md`, `DEBUGGER_QUICK_REFERENCE.md`, `DEPLOYMENT_CICD.md` exist ONLY in stale worktree `.claude/worktrees/agent-a2050ff88aadd0d2c/docs/`; `HTTPS_SETUP.md` gone everywhere. Also `data/telemetry/` + `data/replay-sessions/` are runtime output but not gitignored (`data/operational/` now is).
- **MF-04 — Healing score baseline reconciliation.** Two parts: (a) deterministic — `healingEngine.test.ts` `expect(MAX_SCORE).toBe(49)` diverged from the weights; `selfHealing.test.ts` SH-106b same family. (b) flaky pool — 28 of 65 failures rotate per run across `flakyApiIntegration`, `selfHealingApi`, `autoFileDefectApi` (shared state).

## Token discipline (learned 2026-07-16)

Context is cumulative — every turn re-sends the transcript. Biggest costs: files written inline (~64k this session, counted twice: Write output + file state), the old CLAUDE.md (25.4k, now 3.4k), long commit messages (5.3k). **Do not run the full suite** — the regression rule makes scoped runs the valid evidence. Keep commits ~600 chars. Caveman prose per CLAUDE.md.
