# NL Locator Inline Aliases — Design Spec
**Date:** 2026-06-04
**Status:** Approved
**Author:** Harmeet Saini / Claude

---

## Problem

NL aliases are currently a separate admin-only silo (`nl-locator-aliases.json`, managed via Admin → Settings → Locator Alias Map). SDETs who create locators must ask an Admin to add NL nicknames in a completely different screen. The two surfaces (Locator Repository and Alias Map) have no connection — an SDET cannot self-serve NL hints for their own locators.

---

## Goal

Allow SDETs to add NL nicknames ("hints") directly on each locator record, inside the Locator Repository edit modal. The NL engine merges locator-level hints with the existing Admin Alias Map at query time — no duplication, no migration, Admin map untouched.

---

## Scope

- Add `nlAliases?: string[]` to the `Locator` type
- Add collapsible "NL Hints" chip-input section to the locator edit modal
- Update `PUT /api/locators/:id` to persist `nlAliases`
- Update `POST /api/nl/suggest` to merge locator-level aliases with Admin map
- Apply +0.05 score boost to locator-level alias matches (tie-breaking)
- Admin Alias Map: **no changes** — continues to serve as governance/cross-project layer

---

## Data Model

```ts
// src/data/types.ts — Locator interface
interface Locator {
  // ... all existing fields unchanged ...
  nlAliases?: string[];   // SDET-defined NL nicknames; optional, backward-compatible
}
```

- Optional field — all existing locator records unaffected (treated as empty array)
- No cap on number of aliases per locator
- Stored inline on the locator JSON record — no separate file or table

---

## NL Engine Merge Logic

**File:** `src/ui/routes/nl.routes.ts` — inside `POST /api/nl/suggest`

**Current:**
```ts
const aliasMap = loadAliasMap(); // Admin map only
```

**After:**
```ts
const adminAliasMap = loadAliasMap();                      // Admin map (unchanged)
const mergedAliasMap = buildMergedAliasMap(               // merge function (new, inline)
  projectLocators,   // already fetched in the route
  adminAliasMap,
);
```

**Merge rules:**
1. For each project locator with `nlAliases` entries → add to merged map under `locator.name`, tagged as source `'locator'`
2. For each Admin map entry → if key not in merged map, add as `'admin'`; if key already exists (same locator name), append Admin aliases tagged as `'admin'`
3. Pass merged map to `ruleMatchSentence()` as before

**Score boost:**
- Locator-level alias match → score + 0.05 (wins ties against Admin map aliases)
- Admin-level alias match → no boost (existing behaviour preserved)
- Boost applied in `resolveLocator()` Pass 2, keyed off the source tag

**Priority order (highest to lowest):**
1. Exact phrase match on locator-level alias (score 0.95)
2. Exact phrase match on Admin alias (score 0.90)
3. Fuzzy/token match on locator-level alias (score 0.70–0.85 + 0.05)
4. Fuzzy/token match on Admin alias (score 0.70–0.85)
5. Pass 3 fuzzy on locator name expansion (unchanged)

---

## UI — Locator Edit Modal

**File:** `src/ui/public/js/06-locators.js`

**Placement:** New collapsible "NL Hints" section inside the existing edit modal, below the Description field.

**Collapsed (default for new locators):**
```
▶ NL Hints
```

**Expanded (auto-expands if locator already has nlAliases):**
```
▼ NL Hints
  Teach the NL engine nicknames for this locator.
  ┌──────────────────────────────────────────────────────┐
  │ [username] ✕  [user name] ✕  [enter username] ✕      │
  │ Type a phrase and press Enter…                        │
  └──────────────────────────────────────────────────────┘
```

**Chip input behaviour:**
- Type phrase → press Enter or comma → chip is created
- Click ✕ on a chip → chip removed
- Duplicate phrases silently ignored
- No maximum limit
- On modal open → existing `nlAliases` pre-populated as chips
- Section auto-expands if locator already has `nlAliases` (non-empty)

**Save flow:**
- On "Save Locator" → `nlAliases` array included in existing `PUT /api/locators/:id` body
- No new API route required

---

## API Changes

### `PUT /api/locators/:id`
- Accept `nlAliases?: string[]` in request body (already passes through unknown fields; explicit whitelist addition needed)
- Persist to locator record
- No validation beyond array-of-strings

### `POST /api/nl/suggest`
- Build `mergedAliasMap` from project locators + Admin map before calling `ruleMatchSentence`
- No change to request/response shape

### All other routes — no change

---

## What Does NOT Change

| Surface | Status |
|---|---|
| Admin → Settings → Locator Alias Map | Unchanged — UI, routes, storage, behaviour all identical |
| `nlRuleEngine.ts` core logic | Unchanged — merge happens in the route, not the engine |
| `nlStore.ts` / `loadAliasMap()` | Unchanged |
| Locator Repository list view | Unchanged |
| Existing locator records | Unchanged — `nlAliases` is optional, missing = empty |

---

## Ownership Model (Runtime)

| Surface | Owner | Purpose | Scope |
|---|---|---|---|
| Locator NL Hints | SDET | Element-level nicknames | Per locator / project |
| Admin Alias Map | Admin | Governance, cross-project, legacy entries | Global |
| NL engine merge | Server | Combines both; locator wins ties | Runtime |

---

## User Flows

### Flow 1 — SDET adds NL hints to a locator
```
Locator Repository → edit locator "usernameField"
  → expand "NL Hints"
  → add chips: "username", "user name", "enter username"
  → Save → PUT /api/locators/:id { nlAliases: ["username","user name","enter username"] }
```

### Flow 2 — NL suggestion uses locator-level hints
```
Script Builder → NL box: "Fill the username"
  → POST /api/nl/suggest
      mergedMap: "usernameField" → ["username","user name","enter username"] (locator, +0.05)
      resolves: FILL + usernameField  (score 0.95) ✓
```

### Flow 3 — Admin override still works
```
Admin → Settings → Locator Alias Map
  → "usernameField" → ["uid field", "user id"]
  → engine merges: 5 aliases total (3 locator @ 0.95 + 2 admin @ 0.90)
  → "uid field" resolves at 0.90, "username" resolves at 0.95
```

---

## Files to Change

| File | Change |
|---|---|
| `src/data/types.ts` | Add `nlAliases?: string[]` to `Locator` interface |
| `src/ui/routes/projects.routes.ts` | Whitelist `nlAliases` in `PUT /api/locators/:id` |
| `src/ui/routes/nl.routes.ts` | Add `buildMergedAliasMap()`, use merged map in suggest route |
| `src/utils/nlRuleEngine.ts` | Pass source tag through alias map; apply +0.05 boost in Pass 2 |
| `src/ui/public/js/06-locators.js` | Add collapsible NL Hints chip-input section to modal |

---

## Out of Scope

- Migration tool to move Admin map entries onto locators (future, opt-in)
- Per-alias weighting/scoring beyond the locator vs admin boost
- Alias suggestions auto-generated from locator name (Tier 1 already handles this via `expandLocatorName`)
- Cross-project alias inheritance
