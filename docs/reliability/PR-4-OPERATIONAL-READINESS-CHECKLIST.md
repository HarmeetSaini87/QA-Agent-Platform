# PR-4 — Operational Readiness Checklist
**Status:** CHECKLIST — the final gate before the Phase 2 Readiness Review. Items are filled in by the owner/tester; engineering has no more to build here.
**Date:** 2026-07-15
**Purpose:** Prepare the *organization* (not the code) to generate trustworthy operational evidence via W0 Track 3. This is where the **organizational critical path** (real AUT + tester + deployed recorder) becomes concrete.
**Depends on:** PR-1 (repository truthful ✅), PR-3 (operational data model frozen ✅).

---

## 1. Recorder Extension Rollout

- [ ] Recorder extension packaged from `recorder-extension/` (content_script.js + manifest) as a loadable build.
- [ ] Extension **version** stamped and recorded (so telemetry is attributable to a recorder version).
- [ ] Install/enable instructions for the remote test machine documented.
- [ ] Extension → platform connectivity verified (posts to `/api/recorder/step` reach dev server).

## 2. Deployment / Machine Prerequisites

- [ ] Remote test machine identified (per standing constraint: real-app testing runs on a remote machine, `E:\TestForge`-style).
- [ ] Dev server reachable from that machine (`qa-launchpad.test` / port 3003 DNS alias confirmed).
- [ ] Browser + driver present; server-side Playwright headless invariant respected (no `--headed` on the server — Firefox headed RCA).
- [ ] Disk/retention space for telemetry NDJSON streams (§7).

## 3. Tester Workflow

- [ ] A **tester is assigned** (named owner) — this is the critical-path dependency, not engineering.
- [ ] Recording SOP written: launch AUT → record flows → save → confirm locators + widget classification appear.
- [ ] Tester knows the target flows per AUT (what to record, how many, coverage intent).

## 4. AUT Onboarding

- [ ] Real AUT(s) selected across the framework matrix (React / Angular / Vue / PrimeNG / Material / Ant / Salesforce / SAP / banking portal).
- [ ] AUT access (URLs, credentials, environment) provisioned for the tester.
- [ ] Per-AUT expected framework noted (to validate `frameworkHints` against ground truth).

## 5. Environment Readiness *(added — PR-4 expansion)*

- [ ] **Browser versions** pinned + recorded (Chromium/Firefox/WebKit as applicable).
- [ ] **Extension version** pinned (§1) — matches the build tested.
- [ ] **Playwright version** pinned + recorded (execution engine version attributable to events).
- [ ] **Supported frameworks** for this W0 pass enumerated (which of the matrix are in-scope now vs later).

## 6. Operational Support *(added — PR-4 expansion)*

- [ ] **Log locations** documented: recorder diagnostics, `data/healing-log.ndjson`, resolver telemetry, widget NDJSON sink, generated-spec heal logs (`test-results/<runId>/healed.ndjson`).
- [ ] **Diagnostics**: how to tell *why* a recording failed (extension console, server logs, provider try/catch diagnostics per Recorder Law 7).
- [ ] **Recovery steps**: re-record procedure; how to discard a bad recording without polluting the dataset.
- [ ] **Escalation path**: who is contacted when recording/telemetry breaks (owner → engineering), and the SLA.

## 7. Data Governance / Privacy

- [ ] Captured telemetry reviewed for sensitive data (AUT may contain PII in DOM text/labels) — masking policy confirmed for what lands in NDJSON.
- [ ] **Retention** policy for the operational streams set (how long, where, who can read).
- [ ] Storage location secured (not world-readable); consistent with existing secret/masking governance.
- [ ] Confirm the operational envelope (PR-3) carries no unintended sensitive fields.

## 8. Success Criteria *(added — PR-4 expansion; makes W0 objective, not subjective)*

W0 Track 3 is **successful** only when a concrete, measurable bar is met. Proposed (owner to confirm the numbers):

```
Target:      100 recordings across the in-scope framework matrix
Completion:  ≥ 95 recordings complete without fatal recorder error
Telemetry:   every completed recording produces operational events
Schema:      0 operational-envelope schema violations (validates against PR-3 model)
Dataset:     the resulting dataset is accepted (joinable by locatorId; no orphan events)
```

- [ ] Success numbers agreed with the owner.
- [ ] A validator exists (or is planned) to check emitted events against the PR-3 envelope (0 schema violations = objective gate).
- [ ] "Dataset accepted" defined: events correlate by `locatorId` (Operational Correlation Law), no orphans, timestamps sane.

---

## 9. Phase 2 Readiness Review — the six questions

After PR-4, the review answers exactly these. **All six green → Track A (Operationalization) begins.**

| # | Question | Answer |
|---|---|---|
| 1 | **Repository** — healthy (clean clone builds + tracked contexts pass)? | ✅ YES (PR-1: 331/331 from clean clone) |
| 2 | **Operational Schema** — frozen? | ✅ YES (PR-3: envelope + OQ-1/2/3 decided) |
| 3 | **Operational Process** — defined (tester workflow, support, success criteria)? | ⏳ PR-4 completion |
| 4 | **Real AUT** — available? | ⬜ YES / NO (organizational) |
| 5 | **Tester** — assigned? | ⬜ YES / NO (organizational) |
| 6 | **Go for Track A?** | ⬜ YES / NO |

Questions 1–2 are **green now**. Question 3 closes when this checklist is complete. Questions 4–5 are **organizational, not engineering** — they are the true gate, and they cannot be closed by writing code. Question 6 is the owner's call once 1–5 are green.

---

## Milestone framing (approver, 2026-07-15)

| Milestone | Outcome |
|---|---|
| Phase 1 | Built the Reliability Engine |
| Platform Readiness Sprint (PR-1) | Repository truthful, reproducible, governed |
| PR-3 | Canonical operational data model defined |
| **PR-4 (this)** | Organization prepared to generate trustworthy operational evidence |

Only after all four — and a green six-question review — does **Phase 2 Track A** truly begin.
