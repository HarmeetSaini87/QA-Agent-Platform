# RCA History — Root Causes Worth Remembering

> Extracted verbatim from `CLAUDE.md` (2026-07-16). The INVARIANTS these RCAs
> produced remain inline in `CLAUDE.md`; this file keeps the evidence trail.

**Violation of this protocol caused the `--workers=1` regression (2026-05-04): a fix for test ordering broke multi-browser Firefox execution that was previously working. The fix took 8 iterations because impact analysis was skipped.**

**Firefox "browserContext.newPage: Target page, context or browser has been closed" RCA (2026-05-04, Run 40987611):**
- **NOT** a Playwright binary issue. **NOT** a beforeAll fixture issue. **NOT** a video recording issue.
- **ACTUAL RCA:** `suites.routes.ts:198` used `req.body.headed !== false` → defaulted to `headed: true` when UI omits the field → server spawned Playwright with `--headed` flag → Firefox headed mode requires an interactive desktop session → Windows Server has no desktop for the server process → context closed immediately at `newPage`.
- **Fix:** changed to `req.body.headed === true` → headless by default unless UI explicitly requests headed.
- **Proof:** spec ran headless from terminal (`npx playwright test ... --project=firefox`) → passed. Same spec via UI (headed) → failed. After fix → Run 40987611 passed all browsers.
- **Secondary fix:** Scheduled tasks re-registered as `harmeet.saini` (not SYSTEM) with `Interactive/Background` logon mode so services survive RDC disconnect with correct user context.

---

