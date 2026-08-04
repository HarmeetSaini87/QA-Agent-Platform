# QA Agent Platform — Master AI Instructions (Project Intelligence File)
# Auto-loaded every session. Keep lean: this file is BEHAVIOUR (rules that must fire
# before I act). Reference/lookup material lives in docs/ — see § DOC INDEX.
# Last Updated: 2026-07-16

---

## 🚨 MANDATORY PRE-CHANGE PROTOCOL (NON-NEGOTIABLE)

**Before ANY code change, state all of this to the user:**

1. **Root cause confirmed?** What is broken and WHY (not the symptom). Cite file + line.
   No evidence → no fix proposal. Gather evidence first.
2. **Impact analysis** — table covering: what the code does TODAY · what it does AFTER ·
   what else calls/depends on it · does it break existing passing behaviour (y/n + reason) ·
   was it working before, and if so what changed (regression check).
3. **Ask before coding, then wait:** "This affects [X]. Today it works by [Y]. After, by [Z].
   Proceed?" · "Any passing runs of [feature] before this session I should check first?" ·
   "Any scenario where current behaviour must be preserved?"
4. **Check historical evidence** — search `results/` for passing runs of the affected feature
   BEFORE assuming it's broken. If passing runs exist, diff then-vs-now before touching code.
   Never assume "it never worked".
5. **One change at a time** — one root cause per change. Don't bundle hypotheses. If a fix
   fails: stop, re-investigate. Never layer another fix on top.
6. **Comment-out rule — NEVER DELETE OLD CODE.** Comment it out, add new alongside:
   ```ts
   // OLD: <one line: what this did and why it changed>
   // const oldCode = ...;
   const newCode = ...;
   ```
   Commented code is removed ONLY when the user explicitly says ("clean up", "remove old code").
   Never on a timer, never on assumed-complete testing. Cleanup is user-triggered only.

> Skipping this protocol caused the `--workers=1` regression (8 iterations to fix).
> Evidence trail + the Firefox headed-mode RCA: **[docs/RCA_HISTORY.md](docs/RCA_HISTORY.md)**.

---

## 🗣️ RESPONSE STYLE
**Caveman mode** — terse, no filler, full technical substance. Drop articles, pleasantries,
hedging. Fragments OK. Short synonyms. Code blocks unchanged.

## 🧠 GETTING FAMILIAR WITH THIS CODEBASE
**Graph-first, always.** Use the code-review-graph plugin before reading files
(`.code-review-graph/graph.db`, 11 communities). Grep/Read only when the graph can't cover it.
Tool table → **[docs/CODE_GRAPH_TOOLS.md](docs/CODE_GRAPH_TOOLS.md)**.
⚠️ Per global token rules: do NOT invoke graph tools unless the user explicitly asks.

---

## 📍 CURRENT WORK — Operational Platform (2026-07-23)

Branch `phase0-heal-safety`. All commits **local** (no upstream — never pushed).
`✅ O1 → O2 → O2.5 → O3 → MF-03 → O4 → O6 → O7 → O8 → O9` (`8e2d0b3`, review-ratified `5fc76c1`) → **W0 Track 3 is next.**
`src/operational` 233/233 green, policy 10/10, tsc 0. O7 = `/api/operational/analytics/{healing,resolver,locator-health}`;
O8 = "Operational Reliability" UI panel (`js/37-operational.js`, `panel-operational`);
O9 = `src/operational/policy/` pure evaluate→decision skeleton, `POLICY_RULES = []` (empty until Bucket B). O9 freeze invariants ratified — see status doc.

**W0 handoff (next session):** Operational Platform foundation COMPLETE. W0 = Operational Qualification, validation against REAL data only (no synthetic fixtures). **Entry blocker: `data/operational/` is empty — no producer has emitted yet.** W0.1 first step = drive real Healing/Resolver executions through the running platform (port 3003, user-managed) to seed NDJSON; only then W0.2 correlation → W0.3 metrics → W0.4 dashboard → W0.5 analytics → W0.6 evidence package. W0 rule: NO new platform features/caching/AI/policy rules — qualification only. Do NOT start Bucket B until W0 evidence exists.

- **Engine is FROZEN** — Operational Platform is additive emit only, at existing persistence boundaries.
- **Shadow Mode P0 integration is LANDED (`088b231`, 2026-08-04)** — supersedes the old
  "Parked WIP — do NOT pull in" rule for `resolverMode`/`RESOLVER_MODE`. `resolverMode` on
  `AppSettings`, `RESOLVER_MODE` in the run-spawner env, and the `__shadowEval` preamble +
  `shadowBridge` import in generated specs are all committed.
  - **Ships INERT.** Default is `'Legacy'`, where `shadowBridge.evaluate()` returns before
    touching the store or the page. Unrecognised modes fail **closed** — including
    `'Resolver'`, which must NOT run before qualification. Invariants locked by
    `src/utils/__tests__/shadowBridge.test.ts`; do not weaken them.
  - **`generateDebugSpec` must keep importing `__shadowEval`.** `generateStepCode` injects the
    preamble for every step with a `locatorId`, and the debug generator hits that same path —
    without the import every debug step dies with `ReferenceError: __shadowEval is not defined`.
  - The old rationale "Shadow is blocked, locators carry no signals" was **wrong**: 29 of 426
    stored locators carry `.signals`. Shadow emits real telemetry for that subset — relevant to
    the W0 entry blocker below.
- **Do NOT run the full test suite** — the total failure count is not regression evidence (see the
  regression evidence rule in the conformance checklist). Scoped suites only.

**Full state, laws, decisions, gotchas, open workstreams (PR-G1, MF-04) →
[docs/reliability/OPERATIONAL-PLATFORM-STATUS.md](docs/reliability/OPERATIONAL-PLATFORM-STATUS.md)** — read this first when resuming.

---

## ⚠️ ACTIVE PROJECT — DEV INSTANCE (port 3003)

**This is `qa-agent-platform-dev`.** `localhost:3003` and `qa-launchpad.test` are the SAME
machine (DNS alias). All work happens here first.

### STRICT — DO NOT TOUCH PROD UNLESS EXPLICITLY ASKED
- Prod lives at `e:\AI Agent\qa-agent-platform` (port 3000).
- **Never read, edit or modify anything inside `e:\AI Agent\qa-agent-platform\`** during normal work.
- Never run `npm run promote:dev-to-prod` unless explicitly told.
- If a request could affect prod ("update the server", "fix the bug") → apply to dev ONLY.
- Cross into prod only on: **"promote"**, **"push to prod"**, **"update prod"**, **"go live"**.

---

## PROJECT OVERVIEW
- **Type:** AI-driven test automation — UI-first keyword-based Playwright spec generator
- **Stack:** Node.js/TypeScript · Express · Playwright · Vanilla JS frontend · JSON file storage
- **Goal:** SDETs build tests via a keyword UI (no manual coding); suites execute through
  `codegenGenerator.ts` → generated `.spec.ts` → Playwright → RunRecord → Execution History.

```
Browser UI (index.html + modules.js + app.js + recorder.js)
   ↓ REST
Express (src/ui/server.ts) ↓ JSON  data/*.json
   ↓ suite run
codegenGenerator.ts → .spec.ts → Playwright → RunRecord → results/*.json → report
Auth: src/auth/*   Utils: codegenGenerator · healingEngine · licenseManager · recorderParser
                          pageModelManager · visualRegression · nlProvider · notifier · logger
```

## FOLDER STRUCTURE / DATA MODELS
Full structure + entry points → `AGENTS.md`. Types → `src/data/types.ts`.
Store helpers → `src/data/store.ts`. Keywords → `src/data/keywords.json`.
- **Frontend:** edit `src/ui/public/js/*.js` → `npm run build:js` → `modules.js`
- **Backend:** edit `src/ui/server.ts` + `src/utils/*.ts` → `npm run build` → restart

## KEY COMMANDS
```bash
npm run build       # tsc — ALWAYS before restart after any src/ change
npm run build:js    # regenerate modules.js — ALWAYS after editing src/ui/public/js/
npm run test:unit   # vitest
netstat -ano | findstr :3003     # find PID — report to user, do NOT kill
curl -s http://localhost:3003 -o /dev/null -w "%{http_code}"   # read-only health check
npx playwright test tests/codegen/<spec>.spec.ts --headed       # debug a spec
```

### ⚠️ AGENT CANNOT RESTART THE SERVER
Server runs under `setup-persistent-monitors.ps1` with **Admin privileges**. Agent-level
`taskkill` / `npm run ui` fail silently or are blocked.
1. Tell user: *"Restart needed — use Admin → Settings → Reset Server, or force-kill PID `<pid>`
   from `netstat -ano | findstr :3003` then Reset."*
2. Agent responsibility ends at `npm run build`.
3. Never attempt `taskkill`, `npm run ui`, or any process launch for port 3003.
4. Wait for user confirmation before verifying.

**When to restart:** after any `src/` change (build first). Static files (`public/*.html|js|css`)
are served directly — live immediately, no restart.

## SYSTEM BEHAVIOUR
- Auto URL navigation uses `waitUntil: 'domcontentloaded'` (handles SSO).
- Test Data parameterisation generates N `test()` blocks per script row.
- Run polling is HTTP (`/api/run/:runId`), not WebSocket.
- UI rules: read from `src/ui/public/js/` (concatenated into `modules.js`) and `server.ts`.

---

## CRITICAL RULES
1. **`specGenerator.ts` is DEAD CODE** — never import, call or edit it.
2. **Never modify passing test scripts** — if a spec in `tests/codegen/` is green, leave it.
3. **Never pre-load large files** at session start — read only what the task needs.
4. **`keywords.json`** = source of truth for keyword definitions + tooltips.
5. **`ui-reference-lookup.json`** = the selector reference.
6. **Checkpoint / Handoff** → write CLAUDE.md first, confirm in chat after.
7. **Context budget** — never trigger Playwright/getDOM unless the user explicitly asks for a run.
8. **Static files** (`public/*.html|*.js|*.css`) need no server restart.
9. **READ BEFORE EDIT** — read the file first; grep all callers before modifying a function.
10. **BE PRECISE** — exact line ranges; avoid redundant full-file reads.
11. **IGNORE BUILD FOLDERS** — never read/search `dist`, `node_modules`, `.git`, `__pycache__`,
    `test-results` unless explicitly asked.
12. **Frontend module source** — edit `src/ui/public/js/`, then `npm run build:js`.
    **Never edit `modules.js` directly.**
13. **Locator Health tab is a LIVE FEATURE** — `panel-locator-health` (index.html),
    `locatorHealthLoad()`/`locatorHealthRender()` (modules.js), `GET /api/locator-health?projectId=`
    (server.ts). Never remove/break. Data: `data/healing-log.ndjson` + `Locator.healingStats`.
    Project-scoped (`PROJECT_SCOPED_TABS` includes `'locator-health'`).
14. **Flakiness Intelligence is a LIVE FEATURE** — `flakinessEngine.ts` is the pure scoring
    engine (**never** add DB/HTTP calls to it). `data/quarantine.json` = quarantine state.
    `testId = 'TID_' + sha256(suiteId + '::' + testName).slice(0,8)` — stable, never
    rename-sensitive; never key on display name. Only `failRate` gates quarantine —
    alternation/variance are insight signals only.
15. **Token efficiency** — follow `AGENTS.md` § Token Efficiency Rules.
16. **Playwright worker + serial invariants (NEVER break):**
    - `run-spawner.ts` `spawnRunWithSpec()`: single-browser runs MUST pass `--workers=1`.
      Multi-browser (>1 project) auto-scales. Multiple workers on one browser have no benefit
      and break `__globalVars` sharing (each worker = separate Node process, own module scope).
    - `codegenGenerator.ts` `generateCodegenSpec()`: when any script in the suite has
      `storeScope === 'global'` OR `valueMode === 'variable'`, the generated `test.describe()`
      MUST include `test.describe.configure({ mode: 'serial' })` immediately inside it. Serial
      pins all tests to one worker so `__globalVars` is shared in memory. Skipping on failure is
      CORRECT for dependent tests. Suites without global-var deps stay parallel.
    - **History:** added in `a20d169`, wrongly removed in `4ab5815` ("caused tests to be skipped
      on first failure" — that skip is intentional), broke all global var flows, fixed in `8e2579b`.

---

## ⚖️ RECORDER ARCHITECTURE LAWS (v1.0 — frozen 2026-07-08, commit d139cb2)

Inviolable. Violating these creates debt that cannot be unwound without re-testing the pipeline.

1. **Locator Generator generates executable locators only.** `bestSelector()` never collects
   semantic signals — that's `collectSignals()`.
2. **Signal Providers only observe the DOM.** Never mutate it, influence locator generation, or
   make execution decisions. A crashing provider must never interrupt recording (try/catch).
3. **Candidate Providers only discover candidates.** Never rank, score or reject.
4. **Scoring Providers only score candidates.** Never choose a winner.
5. **Decision Engine is the sole component that selects the winner.** One component, one job.
6. **Healing is the last resort.** Resolver exhausts all deterministic strategies (CSS, ARIA,
   text, image signals) before T3 DOM-similarity or T4 LLM healing.
7. **All providers are isolated.** Failures never interrupt recording/execution. Every provider
   runs in an isolated try/catch; diagnostics capture failures, the pipeline continues.
8. **New framework support = new providers.** Never add `if (Angular)` / `if (PrimeNG)` /
   `if (React)` branches to recorder core, the candidate collector or the scoring pipeline.
   Framework-specific behaviour lives in a provider pushed into the right registry.

Pipeline diagram + canonical phase naming → **[docs/RECORDER_PIPELINE.md](docs/RECORDER_PIPELINE.md)**.

---

## 📚 DOC INDEX — open these WHEN the trigger applies

| Open when… | Doc |
|---|---|
| You need architecture of a shipped module (Phase D/E steps, API testing, mobile, governance…) | [docs/ARCHIVED_FEATURE_NOTES.md](docs/ARCHIVED_FEATURE_NOTES.md) |
| You need a feature's spec/plan pointer, or "is X implemented?" | [docs/PLATFORM_MODULE_INDEX.md](docs/PLATFORM_MODULE_INDEX.md) |
| Debugging worker/serial, Firefox headed, or repeating a past mistake | [docs/RCA_HISTORY.md](docs/RCA_HISTORY.md) |
| Working on the recorder pipeline or phase naming | [docs/RECORDER_PIPELINE.md](docs/RECORDER_PIPELINE.md) |
| User explicitly asks for a graph/impact query | [docs/CODE_GRAPH_TOOLS.md](docs/CODE_GRAPH_TOOLS.md) |
| REST API routes / auth middleware / payloads | [docs/API.md](docs/API.md) |
| API testing architecture / test guide / user guide | [docs/API_TESTING_ARCHITECTURE.md](docs/API_TESTING_ARCHITECTURE.md) · [docs/API_TESTING_TEST_GUIDE.md](docs/API_TESTING_TEST_GUIDE.md) |
| Feature backlog / priority queue | [docs/PRODUCT_BACKLOG.md](docs/PRODUCT_BACKLOG.md) |
| Licensing tiers / feature gates / seats | [docs/LICENSING_PLAN.md](docs/LICENSING_PLAN.md) · [docs/CUSTOMER_LICENSE_GUIDE.md](docs/CUSTOMER_LICENSE_GUIDE.md) |
| Customer install / seed data / SMTP | [docs/INSTALLATION_GUIDE.md](docs/INSTALLATION_GUIDE.md) |
| Element Reliability Platform / operational work | [docs/reliability/](docs/reliability/) |

> ⚠️ **Known doc rot (pre-existing, 2026-07-16):** `SDET_GUIDE.md`, `DEBUGGER_QUICK_REFERENCE.md`,
> `DEPLOYMENT_CICD.md` and `HTTPS_SETUP.md` were referenced by this file but **do not exist in
> `docs/`**. The first three survive only in a stale worktree
> (`.claude/worktrees/agent-a2050ff88aadd0d2c/docs/`); `HTTPS_SETUP.md` is gone entirely.
> Deliberately NOT linked above — a pointer to a missing file is worse than no pointer.
> Recover them from the worktree or delete the references for good.

---

## USER COMMANDS

Explicit, user-triggered only. Act only on the keyword.

### COMPACT
Summarize the conversation into 5–7 bullets for handoff:
```
## Session Handoff — [date]
**Project:** qa-agent-platform-dev (port 3003)
**What we did:** …   **Key decisions:** [decision + reason]
**Files changed:** `path/to/file.ts` — what changed
**Next steps:** …
**Gotchas:** specGenerator.ts is dead code · never modify passing scripts ·
never touch prod unless user says "promote"
```

### Superpowers
**Only invoke superpowers skills when the user explicitly asks. Never proactively.**

| User says | Do |
|---|---|
| `implement component/subcomponent` / `execute the component plan` | Load `docs/superpowers/plans/2026-04-20-component-subcomponent.md`, execute task-by-task via `superpowers:subagent-driven-development` |
| `review component design` / `show component spec` | Read + summarize `docs/superpowers/specs/2026-04-20-component-subcomponent-design.md` |
| `brainstorm [feature]` | `superpowers:brainstorming` |
| `write a plan for [feature]` | `superpowers:writing-plans` |
| `review my changes` | `superpowers:requesting-code-review` |
| `debug [issue]` | `superpowers:systematic-debugging` |

> Already COMPLETE — do not re-execute: flakiness (2026-04-26) · trace viewer (2026-04-27) ·
> defect filing (2026-04-28). Plans live under `docs/superpowers/plans/`.
