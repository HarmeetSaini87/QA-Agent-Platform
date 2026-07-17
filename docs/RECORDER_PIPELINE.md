# Recorder Pipeline & Phase Naming (Reference)

> Extracted verbatim from `CLAUDE.md` (2026-07-16). Recorder Laws 1-8 stayed
> inline in `CLAUDE.md` — they gate behaviour. This is the read-only pipeline map.

**Pipeline summary (read-only reference):**
```
Recording Pipeline                    Execution Pipeline
──────────────────                    ──────────────────
DOM                                   Locator + Signals (from locators.json)
 └─ Signal Providers                   └─ Candidate Providers  (Phase 3A)
     └─ Signal Store (locators.json)       └─ Candidate Set
                                               └─ Scoring Providers  (Phase 3B)
                                                   └─ Decision Engine  (Phase 3C)
                                                       └─ Execution
                                                           └─ Healing (last resort)
```

**Phase naming (canonical):**
- Phase 1 — Signal Collection ✅
- Phase 2 — Signal Persistence ✅
- Phase 3A — Candidate Generation (next)
- Phase 3B — Candidate Scoring
- Phase 3C — Decision Engine
- Phase 4 — Confidence Resolution (resolver as primary execution path)
- Phase 5 — Context Collector (viewport, scroll container, shadow chain)
- Phase 6 — Intelligent Healing (resolver-backed T3/T4)
- Phase 7 — Universal Element Fingerprint

---

