# Suite Scheduler (Visual Builder) & Suite Clone — Design Spec
**Date:** 2026-06-22
**Status:** Approved — ready for implementation planning

---

## Problem Statement

The existing Schedule tab inside the Edit Suite modal exposes a raw cron expression field and a single "Daily 9am" preset. Non-technical users cannot self-serve scheduling without understanding cron syntax. Additionally, there is no way to run the same suite against a different environment (e.g. Staging vs QA) without manually duplicating the suite by hand. This spec covers two companion features that solve both problems.

---

## Feature 1 — Visual Schedule Builder

### Rules (Non-Negotiable)

| Rule | Value |
|---|---|
| Schedule per suite | Optional — suite works without one |
| Schedules per suite | Maximum **1** |
| Environments per schedule | Exactly **1** (single select) |
| Cron visibility | Hidden by default — power-user toggle only |
| Conflict behaviour | If suite already running when schedule fires → **queue the run** |
| Timezone | UTC only (V1) |

### Schedule Tab — No Schedule State

When the suite has no schedule, the tab shows:

```
🕐 Scheduled Runs

No schedule set for this suite.
[ + Create Schedule ]
```

Clicking **+ Create Schedule** expands the visual builder inline (no modal-within-modal).

### Schedule Tab — Visual Builder (Expanded)

```
How often should this suite run?

[ Hourly ]  [ Daily ]  [ Weekly ]  [ Fortnightly ]  [ Monthly ]

(contextual sub-options appear below based on selection)

Weekly selected →
  Run on:  [ Monday ▼ ]    At:  [ 09 ] : [ 00 ]  UTC

Monthly selected →
  Run on day:  [ 1st ▼ ]   At:  [ 09 ] : [ 00 ]  UTC

Daily / Hourly selected →
  At:  [ 09 ] : [ 00 ]  UTC   (Hourly ignores time field)

Environment:   [ Staging ▼ ]       ← single select, required
Schedule Name: [ Nightly Regression ]  ← free text, required

📅 Next run: Monday 30 Jun 2026 at 09:00 UTC   ← live preview

▶ Show cron expression    ← collapsed by default, read-only when shown

[ Save Schedule ]   [ Cancel ]
```

**Builder behaviour:**
- Frequency chips are mutually exclusive — one active at a time
- Sub-options (day, date) appear/disappear based on selected frequency
- **Next run preview** recomputes live on every field change
- Cron expression is derived from the builder selections and displayed read-only when toggled — user cannot type raw cron in V1
- Environment dropdown shows all environments for the suite's project
- Both Environment and Schedule Name are required — Save is disabled until both are filled

### Schedule Tab — Schedule Exists State

When a schedule is already configured, the tab shows a summary card:

```
🕐  Nightly Regression                      [ Edit ]  [ Delete ]

Every Monday at 09:00 UTC
Environment: Staging
Last run:  23 Jun 2026 09:00 — ✅ Passed
Next run:  30 Jun 2026 09:00

[ ● Enabled ]   ←toggle→
```

**Behaviour:**
- **No "+ Create Schedule" button** — enforces 1-per-suite at UI level
- **Edit** re-opens the visual builder pre-populated with current values
- **Delete** removes the schedule with a confirmation prompt
- **Enabled toggle** calls `PUT /api/schedules/:id` with `{ enabled: true/false }` — pauses/resumes the cron job without deleting it
- Last run status and next run are read from the schedule record

### Execution Page — Environment Pre-selection

When a suite has an active schedule, a soft info banner appears above the environment selector on the Execution page:

```
┌──────────────────────────────────────────────────────────┐
│  🕐  Nightly Regression — Every Monday 09:00 UTC         │
│  Scheduled environment: Staging                          │
│  This manual run is independent — your schedule          │
│  will not be affected.                                   │
└──────────────────────────────────────────────────────────┘

Environment:  [ Staging ▼ ]   ← pre-filled from schedule; user can override freely
```

When the suite has **no schedule**, the environment dropdown defaults to the first environment in the project list. No banner shown.

### Execution History — Run Origin Column

Every run row shows what triggered it so users never need to guess:

| Icon | Label | Meaning |
|---|---|---|
| 🕐 | Schedule name | Auto-run fired by cron |
| 👤 | Username | Manual run from Execution page |

Example rows:
```
🕐  Nightly Regression  →  Staging      ✅ Passed   Mon 23 Jun 09:00
👤  harmeet.saini       →  Production   ❌ Failed   Mon 23 Jun 11:34
```

The `executedBy` field already exists on `RunRecord` and is set to `scheduler:<label>` by the scheduler — this column just surfaces it visually.

### Backend — No New Routes Required

The backend is fully implemented:
- `POST /api/schedules` — create
- `PUT /api/schedules/:id` — update / enable-disable
- `DELETE /api/schedules/:id` — delete
- `GET /api/schedules?suiteId=` — fetch for suite

The only backend guard to add: **reject `POST /api/schedules` if the suite already has a schedule** (return `409 Conflict`). This enforces the 1-per-suite rule at API level, not just UI level.

---

## Feature 2 — Suite Clone

### Purpose

A user who needs the same suite running against two environments (e.g. Staging and QA) creates a clone. The clone shares all script references with the original — editing a script updates both suites automatically. Only suite-level config differs (name, environment, schedule).

### What Gets Cloned

| Field | Behaviour |
|---|---|
| `name` | User provides a new name in the clone modal |
| `description` | Copied from original |
| `scriptIds` | Copied (shared references — not duplicated) |
| `projectId` | Copied |
| `beforeEachSteps` / `afterEachSteps` | Copied |
| `fastMode` / `fastModeSteps` | Copied |
| `overlayHandlers` | Copied |
| `retries` | Copied |
| Schedule | **NOT copied** — user configures fresh on the clone |
| `createdBy` | Set to the cloning user |
| `createdAt` | Set to now |

### Suite List — Actions Column

Current actions: `[ Edit ] [ Delete ]`
After this feature: `[ Edit ] [ Clone ] [ Delete ]`

No other changes to the suite list page.

### Clone Modal

Triggered by clicking **Clone** on any suite row:

```
┌──────────────────────────────────────────────────┐
│  Clone Suite                                     │
│                                                  │
│  New name:  [ Login Suite [QA]          ]        │
│                                                  │
│  ℹ️  All scripts are shared with the original.  │
│  Changes to scripts apply to both suites        │
│  automatically.                                  │
│                                                  │
│  Schedule will not be copied — configure it     │
│  after cloning.                                  │
│                                                  │
│  [ Clone Suite ]   [ Cancel ]                   │
└──────────────────────────────────────────────────┘
```

**Behaviour:**
- New name pre-filled as `{original name} [Copy]` — user edits it
- Clone Suite button disabled until name is non-empty
- On success: suite list refreshes, new suite appears at top, success toast shown
- New suite opens directly in Edit modal so user can immediately set the schedule

### Backend — New Route Required

```
POST /api/suites/:id/clone
Body: { name: string }
Response: the new TestSuite record
```

Server reads the original suite, copies the allowed fields (see table above), assigns a new `id` and `createdBy`/`createdAt`, writes to store, returns the new record.

---

## What Is Not in V1 Scope

- Multiple schedules per suite
- Multiple environments per schedule
- Timezone selection (UTC only)
- Email / Slack notification on schedule completion
- Cloning a suite across projects
- Script-level clone (out of scope entirely)

---

## Files Expected to Change

| File | Change |
|---|---|
| `src/ui/public/js/10-suites.js` | Visual builder, clone modal, schedule card, enabled toggle |
| `src/ui/public/index.html` | Replace existing sched-form markup with builder skeleton |
| `src/ui/routes/schedules.routes.ts` | Add 409 guard on POST when suite already has schedule |
| `src/ui/routes/suites.routes.ts` | Add `POST /api/suites/:id/clone` route |
| `src/ui/routes/runs.routes.ts` (or history UI) | Surface `executedBy` origin icon in execution history |
| `src/data/types.ts` | No changes expected — `ScheduledRun` and `TestSuite` types are sufficient |
