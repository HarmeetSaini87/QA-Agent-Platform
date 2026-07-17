# Product Backlog — QA Agent Platform
Last updated: 2026-06-05

Items are listed in priority order within each section.
Items marked 🔒 are blocked until the items above them are complete.

---

## ✅ Recently Shipped

### Hardened One-Click Installer v2.0 — shipped 2026-06-22 (dev)
Vendor-side `scripts/package-release.ps1` produces a single self-contained zip:
**obfuscated `dist/`** (`javascript-obfuscator`, `npm run build:harden`), **bundled `node_modules`**, **bundled Playwright browsers**. Customer-side `scripts/install.ps1` does **zero build / npm / download** — extract, copy, register NSSM service, start. Works on Windows Server + Win10/11 (Pro/Home). Friendly-URL reverse proxy: `scripts/setup-iis.ps1` (self-installs IIS + URL Rewrite + ARR, creates site + binding + hosts entry) and `scripts/setup-apache.sh` (self-installs Apache + proxy mods on Ubuntu/Debian/RHEL).
**Follow-ups:** asymmetric (RSA) license signing to make keys forgery-proof; optionally bundle portable Node + NSSM + IIS MSIs for air-gapped clients; promote to prod.

---

## 🟡 Active / Next Up

### BL-001 — Before Request UX Improvements
**Status:** Ready to implement  
**Description:** Rename technical labels to plain-English equivalents in the Before Request (① Before Request) section of the collection editor.

Changes:
- "Literal" → "Fixed Value"
- "Collection Var" → "From another variable (Collection Variable)"
- "Env Var" → "From environment"
- Column header "Set To" → "How to set it"
- Fix stale empty-state text (still says "+ Add Rule" after button was renamed)
- Add 4th option: "Generate (random)" — grouped dropdown of 56 dynamic tokens from `keywords.json`

**Where:** `src/ui/public/js/24-api-collections.js` → `_apiColPreVarsRender()`

---

### BL-002 — Data File Runner (CSV / JSON Dataset)
**Status:** Design approved — see proposal below  
**Description:** Allow users to upload a CSV or JSON file in the Collection Run dialog. The runner repeats the entire collection once per row, substituting `{{columnName}}` variables with each row's values. Zero code required.

**Full Design Proposal:** See section "Data File Runner — Design Proposal" below.

---

## 🔵 Backlog (implement after Active items)

### BL-003 — Scheduled Monitors
**Status:** Backlog — implement AFTER BL-001 and BL-002 are complete  
**Priority:** Medium-High (enterprise value)  
**Description:** Allow users to schedule a collection to run automatically on a cron schedule (e.g. every 15 minutes, daily at 9am). Send email/webhook alert if the run fails.

No-code approach:
- UI: "Schedule" button on a collection → pick frequency from dropdown (Every 15 min / Every hour / Daily / Weekly / Custom cron)
- Pick environment to run against
- Set notification email/webhook
- Dashboard shows last run status + next scheduled run

**Dependencies:** Needs BL-001 and BL-002 done first. Requires a cron/job scheduler on the backend (node-cron or similar).

---

### BL-004 — Mock Server
**Status:** Backlog  
**Priority:** Medium  
**Description:** Allow users to define saved example responses per endpoint. The platform serves a mock API on a local port so frontend teams can develop against it before the real API is ready.

No-code approach:
- Per-request: add "Example Response" tab — set status code + body JSON
- "Start Mock Server" button → serves all examples on a local port (e.g. localhost:4000)
- Auto-generates mock URL shown to user

---

### BL-005 — Visualizer / Response Charts
**Status:** Backlog  
**Priority:** Low  
**Description:** After a run, allow users to visualise response data as a table or chart (bar, line, pie) without writing code. Select which JSON fields to plot from a dropdown.

---

### BL-006 — Visual Baselines: Slider Overlay Diff Viewer
**Status:** Backlog — implement AFTER Visual Baseline fix (3-panel B+A+D) is live  
**Priority:** Medium  
**Description:** Add a drag-to-compare slider overlay on the Visual Diff section in the execution report and Visual Baselines module. User drags a vertical divider between the Baseline (approved) and Actual (this run) images — identical to Percy's and Applitools' slider UX. The diff panel remains as a third static panel alongside the slider.  

**Implementation notes:**
- Pure CSS + vanilla JS — no library needed
- Slider overlays Baseline and Actual images at the same position/size
- Drag handle snaps to pixel boundaries
- Works in execution-report.html and in the vrViewDiff popup in `20-visual-regression.js`
- No backend changes required — purely frontend enhancement

**Dependency:** Visual Baseline 3-panel fix must be live first.

---

### BL-D365-001 — Microsoft Dynamics 365: Full Native Integration (Post-Demo Phase)
**Status:** Backlog — implement AFTER D365 demo is complete and client is signed  
**Priority:** High (enterprise vertical, high ARR)  
**Added:** 2026-06-11 — deferred from demo sprint deliberately  

**Context:** The demo sprint (plan: `docs/superpowers/plans/2026-06-11-d365-demo-adapter.md`) delivers a self-contained adapter module with Azure AD auth, DataVerse REST runner, and D365 locator hints. This backlog item covers the full production-grade D365 vertical after the demo converts.

**Full-Scope Items (in priority order):**

#### BL-D365-001a — MSAL Interactive + Device Code Auth Flows
- Add Microsoft Authentication Library (MSAL) for user-delegated auth (not just service principal)
- Support device code flow for headless server-side auth
- Required for testing actions that are permission-scoped per user (e.g. field-level security)
- **Dependency:** Demo adapter (BL-D365-001 demo plan) must be live

#### BL-D365-001b — D365 Locator Auto-Enrichment on First Run
- Before first test run against a D365 org, auto-scan the live D365 DOM and enrich `data/d365-locator-hints.json` with discovered `data-id` attributes
- Eliminates the manual "self-healing enrichment" step that the demo requires
- Approach: headless Playwright page crawl → extract all `[data-id]` elements → merge into hints store
- **Dependency:** Demo adapter live; self-healing engine already exists

#### BL-D365-001c — D365 Keyword Actions (Platform-Native)
- Add D365-specific keywords to `keywords.json`:
  - `D365_NAVIGATE` — navigate to entity list / form by entity name
  - `D365_OPEN_RECORD` — open record by GUID or filter
  - `D365_FILL_FIELD` — fill form field by logical name (not data-id)
  - `D365_RIBBON_CLICK` — click ribbon button by label
  - `D365_LOOKUP_SELECT` — search and select a lookup field value
  - `D365_BPF_NEXT_STAGE` — advance Business Process Flow
  - `D365_SUBGRID_CLICK_ROW` — click a row in a named subgrid
  - `D365_ASSERT_FIELD` — assert field value by logical name
- Each keyword maps to a Playwright action using `src/d365/d365-locators.ts`
- **Dependency:** BL-D365-001b (locator enrichment) + existing `codegenGenerator.ts` keyword extension pattern

#### BL-D365-001d — DataVerse Assertion Library
- Add D365-specific assertion types to the existing Assertion Engine:
  - `D365_ASSERT_RECORD_EXISTS` — confirm a record matching OData filter exists
  - `D365_ASSERT_FIELD_VALUE` — assert a specific field value on a record by GUID
  - `D365_ASSERT_RECORD_COUNT` — assert count of records matching a filter
  - `D365_ASSERT_RELATIONSHIP_EXISTS` — assert a related record exists in a subgrid
- These use the DataVerse REST client, not Playwright — pure API assertions
- **Dependency:** DataVerse client from demo adapter; Assertion Engine (`src/api-runtime/assertion-engine/`)

#### BL-D365-001e — D365 Session Persistence (Persistent Auth Context)
- Demo uses fresh auth per run (slow for large suites). Production needs:
  - Playwright browser context save/restore (storageState) with D365 session cookies
  - Auto-refresh when session expires (detect D365 login redirect, re-auth, resume)
  - Per-project D365 session store in `data/d365-sessions/<projectId>.json`
- **Dependency:** Demo adapter; existing execution engine session patterns

#### BL-D365-001f — D365 Test Intelligence (AI-Suggested D365 Test Cases)
- Feed a D365 entity schema (from DataVerse metadata API: `GET /api/data/v9.2/$metadata`) into the existing AI Test Generator
- Auto-suggest CRUD test cases per entity (create/read/update/delete + required field validation)
- Negative test generation: missing required fields, invalid lookup values, duplicate detection
- **Dependency:** BL-D365-001c (D365 keywords); existing `src/api-intelligence/engines/negative-test-generator.ts`

#### BL-D365-001g — Power Apps Canvas App Support
- Current hard blocker: cross-origin iframes — recorder cannot inject into them
- Approach: DataVerse API-based setup/teardown for canvas app data, combined with coordinate-based UI interaction (fragile but functional for demo scenarios)
- Longer term: investigate PCF (Power Component Framework) test hooks
- **Effort:** Large — 3–4 week research spike first
- **Dependency:** All other BL-D365-001 items complete

#### BL-D365-001h — D365 CI/CD Pipeline Template
- Pre-built Azure DevOps pipeline YAML for D365 test execution:
  - Auth via service principal (env vars, no stored secrets)
  - Run collection against D365 dev/UAT/prod orgs
  - Publish test results to Azure Test Plans
  - Jira defect auto-filing on failure
- **Dependency:** BL-D365-001c + BL-D365-001d

**Market opportunity:** Every enterprise running D365 needs test automation. Tricentis/EasyRepro are the current market leaders — neither has AI-native test generation or self-healing at this platform's level. Pricing model: D365 vertical add-on license (Tier 3+).

---

## 📋 Data File Runner — Design Proposal (CONFIRMED 2026-05-30)

### Confirmed Design Decisions
| # | Decision | Confirmed |
|---|---|---|
| 1 | Data files **saved for reuse** with a name — stored in DB, selectable from a library | ✅ Yes |
| 2 | Per-collection default data file | ❌ Skip — use "Recently used" dropdown in run dialog instead |
| 3 | Export CSV contains **Pass/Fail per step only** — no response bodies. Two exports: Summary CSV + Step Detail CSV | ✅ Yes |
| 4 | Max rows = **500, global admin setting** only (Admin → Settings → API Testing) | ✅ Yes |

---

### What it does
Upload a CSV or JSON file. The collection runner executes the full collection **once per data row**, injecting each row's values as variables. Supports `{{columnName}}` syntax everywhere (URL, headers, body, assertions).

**Example:**
```
users.csv:
email,password,expectedRole
admin@test.com,Admin123,admin
user1@test.com,Pass456,viewer
user2@test.com,Pass789,editor
```
→ Collection runs 3 times. Each run: `{{email}}`, `{{password}}`, `{{expectedRole}}` are set from that row.

---

### Where it lives — 4 existing pages touched

#### Page 1 — Collection Editor
Small informational banner below request list:
- Auto-detects all `{{varName}}` used across all requests in the collection
- Shows detected variables: "This collection uses: {{email}} {{password}} {{expectedRole}}"
- "Download sample CSV" button generates a ready-to-fill template with those column headers

#### Page 2 — Run Dialog (main entry point)
New "Data File" section between Environment picker and Run button:

```
┌──────────────────────────────────────────────────────────┐
│  📂 Data File  (optional)                                │
│  ─────────────────────────────────────────────────────── │
│  Recently used:  [ — select a saved file — ▼ ]          │
│                     — or —                               │
│  [ Upload new CSV / JSON file ]   or drag & drop         │
│                                                          │
│  ✔ 3 rows detected                                       │
│  ✔ Columns: email | password | expectedRole              │
│                                                          │
│  Preview (first 3 rows):                                 │
│  ┌────────────────┬────────────┬───────────────┐         │
│  │ email          │ password   │ expectedRole  │         │
│  ├────────────────┼────────────┼───────────────┤         │
│  │ admin@test.com │ Admin123   │ admin         │         │
│  │ user1@test.com │ Pass456    │ viewer        │         │
│  └────────────────┴────────────┴───────────────┘         │
│                                                          │
│  Save this file as: [ Admin Users ____________ ] 💾      │
│                                                          │
│  If a row fails: [ Continue to next row ▼ ]             │
│                                                          │
│  ℹ️  Collection will run 3 times total.                   │
└──────────────────────────────────────────────────────────┘

                [ ▶ Run Collection × 3 ]
```

#### Page 3 — Run Results Page
Each iteration shown as a collapsible group:
```
Run: User Login Flow  •  3 iterations  •  2 passed / 1 failed
─────────────────────────────────────────────────────────────
▼ Row 1 — admin@test.com          ✅ PASSED   1.2s  [expand]
▼ Row 2 — user1@test.com          ✅ PASSED   0.9s  [expand]
▼ Row 3 — user2@test.com          ❌ FAILED   1.1s  [expand]
  ├─ POST /auth/login              ✅ 200 OK
  ├─ GET /users/me                 ✅ 200 OK
  └─ GET /admin/dashboard          ❌ 403 — Expected 200, got 403

[ 📊 Export Summary CSV ]   [ 📋 Export Step Detail CSV ]
```

**Export — Summary CSV** (one row per data file row):
`Row | Identifier | Status | Duration | Steps Passed | Steps Failed | First Failed Step | Failure Reason`

**Export — Step Detail CSV** (one row per step per iteration):
`Row | Identifier | Step Name | Status | HTTP Status Code | Duration | Assertion Failures`
→ No response bodies. Failure reason = assertion message only (e.g. "Expected 200, got 403").

#### Page 4 — Runs History List
Badge on data-file runs: `📂 users.csv (3 rows)  •  2/3 passed`

---

### Data File Library
Saved files stored in `data/api-data-files/` (one JSON per file).  
Routes:
- `POST /api/data-files` — upload + parse + save with name
- `GET /api/data-files` — list all saved files (name, rowCount, columns, lastUsed)
- `DELETE /api/data-files/:id`

---

### Backend execution flow

1. Upload: `POST /api/data-files` → parse CSV/JSON → validate headers → store as `data/api-data-files/<id>.json` → return `{ id, name, columns[], rowCount, preview[] }`
2. Run: `POST /api/api-collections/:id/run  { dataFileId, envId, stopOnFailure }`  
   → load rows by dataFileId → loop: `WorkflowEngine.execute()` × N rows, each row merged into `initialContext`  
   → store all results under same `runId`, each `ApiStepResult` gets `iterationIndex` + `rowIdentifier`
3. Results: `GET /api/api-runs/:runId` → returns `stepResults` grouped by `iterationIndex` + `iterationSummary[]`

---

### File format support
| Format | Notes |
|---|---|
| CSV (first row = headers) | Most common — Excel/Google Sheets export |
| JSON array `[{...}]` | Developer-friendly |
| JSON with `data` key `{"data":[...]}` | Postman-compatible |
| Max file size | 5 MB |
| Max rows | **500 — global admin setting** (Admin → Settings → API Testing → "Max rows per data file run") |

---

---

## 🚀 TestForge GTM Feature Backlog (added 2026-06-05)
*Source: Market research vs paid competitors (Functionize, Mabl, Testim, TestRigor, KaneAI, Applitools, etc.)*
*Full research: see `Competitor Backlog.md`*

### BL-GTM-001 — Mobile Testing via Cloud Grid Integration
**Status:** ✅ NEXT — starting 2026-06-06
**Priority:** P1 — required for enterprise deals
**Description:** Integrate LambdaTest or BrowserStack device cloud API so Playwright scripts can run on real iOS/Android devices. Add device selector to the Run dialog.
**Why:** No mobile = blocked from mid-market and enterprise buyers. Competitors (Perfecto, LambdaTest, BrowserStack) charge a premium for this.
**Scope:** New execution target in runner + device/OS picker in Run dialog + results show device info.

---

### BL-GTM-002 — Performance / Load Baseline Testing (k6 integration)
**Status:** Backlog — after BL-GTM-001
**Priority:** P2 — closes "unified stack" story
**Description:** Wrap k6 open-source runner to run basic load tests from within TestForge. Show response times, error rates, and throughput per endpoint. No separate tool needed.
**Why:** Buyers currently need k6 Cloud ($99/mo) or BlazeMeter separately. Including it in TestForge = unique unified platform story.
**Scope:** New "Performance" run type + k6 script generation from API collection + results dashboard.

---

### BL-GTM-003 — Jira Story → Test Case Generation (extend NL)
**Status:** Backlog
**Priority:** P0 — core AI differentiator
**Description:** Extend existing `nl.routes.ts` NL test generator to accept a Jira issue URL or story text as input. Generate test steps directly from acceptance criteria.
**Why:** TestRigor and KaneAI do plain-English generation. Jira integration is the enterprise-specific version buyers want.
**Scope:** New input mode in NL generator + Jira API call to fetch issue description + map to test steps.

---

### BL-GTM-004 — AI-Assisted API Test Generation from OpenAPI Spec
**Status:** Backlog
**Priority:** P1
**Description:** Add an "AI Generate" button to the API Collections module. User pastes/imports an OpenAPI spec; LLM generates a full test collection with assertions. Builds on existing `openapiImport.ts`.
**Why:** The API runner exists. The OpenAPI importer exists. The missing layer is LLM-powered test step + assertion generation on top of the imported endpoints.
**Scope:** New LLM call in `nl.routes.ts` or `api-intelligence/` + UI button in collection editor.

---

### BL-GTM-005 — Accessibility Testing (WCAG scan per run)
**Status:** Backlog
**Priority:** P3 — emerging compliance requirement
**Description:** Run `axe-core` accessibility scan during Playwright execution. Report WCAG 2.2 violations per page as a new tab in the execution report.
**Why:** WCAG compliance is a growing enterprise procurement requirement. Low effort — axe-core has a Playwright integration.
**Scope:** Optional flag on suite run + axe injection in Playwright spec + new "Accessibility" tab in execution report.

---

### BL-GTM-006 — Human-in-the-Loop AI Review Queue
**Status:** Backlog
**Priority:** P2
**Description:** When AI generates test steps (NL, Jira, OpenAPI), instead of running immediately, route them to an "AI Proposals" approval queue. QA lead reviews, approves/rejects, then CI runs.
**Why:** Gartner: 67% of teams want AI-generated tests but only trust them with human review. No competitor has a clean approval-workflow UI for this.
**Scope:** New "Proposals" queue page + approve/reject actions + CI integration holds until approved.

---

### BL-GTM-009 — Query Params Array Not Serialised into HTTP Request
**Status:** Fixed — `node-executor.ts` line 75, falls back to `.params` field. Build clean 2026-06-11.
**Priority:** P1 (blocks demo UC-15 and any real-world query-param filtering use case)
**Description:** The `params` array on `ApiTestStep.request` is stored and displayed in the UI Query Params tab but is **not appended to the URL** by the execution engine. The HTTP request fires without any query string — the engine only uses the `url` field verbatim.
**Evidence:** UC-15 sent `GET /comments` (no query string) despite `params: [{postId:3},{_limit:5}]`. Response etag matched the full unfiltered 500-comment response.
**Workaround (current):** Embed query params directly in the URL string — `?postId=3&_limit=5`.
**Fix:** In the execution engine (likely `src/api-runtime/` or `apiVariables.ts`), before firing the request, iterate `step.request.params` and append as URL query string with variable substitution applied per param value.

---

### BL-GTM-008 — Before Request: Variable Getter + Computed Expressions
**Status:** Backlog
**Priority:** P2
**Description:** The current "Before Request" (① Before Request) section is setter-only. Add support for reading variables and computing derived values before a request fires — the equivalent of Postman's pre-request script getters:
- `pm.globals.get("key")`
- `pm.collectionVariables.get("key")`
- `pm.environment.get("key")`

**Gap identified:** Users can SET variables (Fixed Value, Generate, From another variable, From environment) but cannot compute a new value from an existing variable — e.g. `"Bearer " + collectionVars.get("token")` or `JSON.parse(collectionVars.get("payload")).id`.

**Proposed approach (no-code first):**
- Add a new `setTo: "expression"` mode with a template field supporting `{{varA}} + "-suffix"` style concatenation
- For power users: optional JS expression sandbox (sandboxed eval, no network access) — same as Postman's pre-request script tab

**Why:** Covers 95% of real-world pre-request patterns. Currently TestForge relies on implicit `{{varName}}` substitution which handles most cases but cannot do string transforms or computed keys.

**Scope:** `24-api-collections.js` `_apiColPreVarsRender()` — add `expression` option to `setTo` dropdown + template input field. Backend `apiVariables.ts` already resolves `{{}}` tokens — extend to evaluate simple expressions.

---

### BL-GTM-007 — Test Data Generation (Faker / PII)
**Status:** Backlog — already in Phase 2 backlog
**Priority:** P3
**Description:** Add a "Generate" token type in the Dynamic Variables tab. User picks from categories (Name, Email, Phone, UUID, Date, etc.) and the runner generates realistic fake data per run.
**Why:** Completes the data-driven testing story. Currently exists as a UI-only placeholder.
**Scope:** Wire up `faker.js` in the variable engine for the existing Dynamic tab.

---

### Non-technical user journey
1. Open collection → click **▶ Run**
2. See "Data File" section → click **Upload new CSV**
3. Pick `users.csv` → platform shows "3 rows detected — columns: email, password, expectedRole"
4. Type a name for the file: "Admin Users" → click 💾 Save for reuse
5. Click **Run Collection × 3** → runs execute in sequence
6. Results page shows 3 grouped rows with pass/fail per row
7. Click **Export Summary CSV** → download a clean spreadsheet, no response bodies, just status per step
8. Next time: open run dialog → "Recently used" shows "Admin Users" → one click to load it
