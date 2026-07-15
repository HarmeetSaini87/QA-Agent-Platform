# W0 — Widget Intelligence Platform — Definition of Done

**Platform:** Widget Intelligence Platform v1.0  
**Series:** W-series (independent from Resolver Q-series)  
**Created:** 2026-07-11  
**Status:** ACTIVE

---

## Purpose

W0 is the first qualification cycle for the Widget Intelligence Platform. It gates
the declaration of "Widget Intelligence Platform v1.0" and permission to begin Phase 2C
(new providers: ComboboxProvider, DatePickerProvider, etc.).

A W0 cycle answers: *Is the platform correct, bounded, and non-regressive before we
expand it?*

---

## Five Tracks

### Track 1 — Regression Validation (Blocker)

Confirms Widget Intelligence did not alter any pre-existing functionality.

| Test Suite | Target | Accept Condition |
|---|---|---|
| Recorder unit tests | All passing pre-2B | Zero regressions |
| Parser unit tests | All passing pre-2B | Zero regressions |
| Locator persistence tests | All passing pre-2B | Zero regressions |
| Code generation tests | All passing pre-2B | Zero regressions |
| Export/import tests | All passing pre-2B | Zero regressions |
| Healing regression tests | All passing pre-2B | Zero regressions |
| Signals regression tests | All passing pre-2B | Zero regressions |
| **Widget platform tests** | 93 tests | 93/93 ✅ |

**Acceptance:** Total test delta = 0 (no existing test may be removed, changed, or broken).

---

### Track 2 — Performance Baseline (Non-blocker; baseline required)

Widget Intelligence runs on every recorded locator. Establish the overhead cost
before any optimization is attempted. Numbers become the v1.0 baseline; future
releases must not regress beyond 2×.

| Metric | Target | Note |
|---|---|---|
| `buildWidgetEvidence()` | < 1 ms | Evidence construction only |
| `analyzeWidget()` end-to-end | < 5 ms | All 4 providers + decision engine |
| 4 providers parallel | < 10 ms | Per-provider + validation overhead |
| Decision engine alone | < 1 ms | Scoring + sort only |
| Recorder per-event overhead | statistically < 5 ms | Versus baseline without widget lib |

**Acceptance:** Numbers recorded. No optimization performed yet. Regression gate = 2× current.

---

### Track 3 — Real Recording Validation (Pending: requires recorder extension)

Record real AUT sessions and verify the full pipeline persists correctly.

Target AUTs (priority order):
1. CKEditor / Quill / TinyMCE — RichTextProvider baseline
2. Angular Material / PrimeNG — Toggle, MultiSelect coverage
3. MUI / Ant Design — Mixed widget scenarios
4. AG Grid — future provider gap analysis

For each recording, verify:
- `widgetEvidence` persisted on locator record
- `widgetModel` present and CLASSIFIED for recognized widgets
- `widgetModel` absent (not null-crashed) for unrecognized elements
- `widgetModelVersion = 1` on all classified locators

Collect baseline statistics:
- % CLASSIFIED vs NO_MATCH
- Provider hit frequency (Toggle / StarRating / MultiSelect / RichText)

**Acceptance:** At minimum 1 AUT recorded end-to-end without crash or data loss. Statistics recorded in W0 report.

**Gate:** PENDING — requires recorder extension on target machine. Does not block W0 close if Tracks 1/2/4/5 pass.

---

### Track 4 — Architecture Validation (Blocker)

Verify the three implementation laws have not been violated. These checks should
become permanent CI gates post-W0.

#### Law 1 — Provider isolation (no provider imports another provider)

Search: any `import` inside `src/widget/providers/` that targets another file in `src/widget/providers/`.

**Acceptance:** Zero cross-provider imports.

#### Law 2 — Extension contract (new provider = 1 file + 1 registry line, nothing else)

Verify: adding `ToggleProvider` required only `toggleProvider.ts` + 1 line in `WIDGET_PROVIDERS[]`.  
Verify: no changes to `widgetDecisionEngine.ts`, `widgetDecisionPolicy.ts`, or any type file were
caused by adding a provider.

**Acceptance:** Extension contract holds for all 4 current providers.

#### Law 3 — No semantic leakage (widget semantics stay inside providers)

Search the entire repository (excluding provider files and test files) for:
- `role=listbox` / `aria-multiselectable`
- `ql-editor` / `ProseMirror` / `cke_editable` / `fr-element`
- `STAR RATING` / `TOGGLE` / `MULTISELECT` / `RICH TEXT` (widgetRule literals)
- `star-rating` / `rich-text` / `multi-select` / `switch` (widgetType literals)

**Acceptance:** Zero matches outside `src/widget/providers/` and test files.

---

### Track 5 — Documentation Freeze (Blocker)

| Document | Status Required |
|---|---|
| ADR-001 | ✅ Already frozen |
| Phase 2B Design Spec | ✅ Already frozen |
| ARCHITECTURE.md — Widget Platform section | Must be added |
| ADR Index | Must include ADR-001 |
| Widget Platform README | Must exist at `src/widget/README.md` |
| Compatibility Matrix | Must state: widgetModel optional, backward compatible |
| Versioning Guide | Must document: bump `WIDGET_MODEL_VERSION` protocol |
| Extension Guide | Must document: how to add a new provider (Law 2 walkthrough) |

**Acceptance:** All eight documents exist and are accurate as of W0 close.

---

## W0 Baseline Statistics (to be filled in W0-REPORT.md)

| Metric | Value |
|---|---|
| Total widget tests at freeze | — |
| CLASSIFIED rate (real recordings) | — (Track 3 pending) |
| NO_MATCH rate (real recordings) | — (Track 3 pending) |
| Provider hit frequency | — (Track 3 pending) |
| Evidence build p99 | — |
| Analyzer p99 | — |
| Recorder overhead p99 | — |

---

## Declaration Gate

Widget Intelligence Platform v1.0 may be declared when:

- [x] Track 1: Zero regressions confirmed
- [ ] Track 2: Performance baseline recorded
- [ ] Track 3: ≥1 AUT recorded (or formally deferred with rationale)
- [ ] Track 4: All three laws validated
- [ ] Track 5: All eight documents frozen
- [ ] W0-REPORT.md written and signed

Phase 2C (new providers) may not begin before this gate is satisfied.
