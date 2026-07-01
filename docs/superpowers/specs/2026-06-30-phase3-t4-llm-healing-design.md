# Phase 3 — T4-LLM Healing Tier Design Spec

**Status:** Approved for implementation  
**Created:** 2026-06-30  
**Owner:** Harmeet Saini  
**Phase context:** Recorder Maturation Roadmap — Phase 3 (Never-Give-Up Layer), T4-LLM sub-phase. T5-Vision is a separate follow-on spec.

---

## Goal

Add an asynchronous AI escalation tier (T4-LLM) that fires after T3 similarity scoring fails to auto-apply a heal. The LLM synthesises a locator suggestion from the stored element fingerprint, T3 candidates, page URL, and keyword context — and writes it as a `pending-review` HealingProposal. The SDET reviews it in the Locator Health tab alongside any T3 proposal. The test run is never blocked.

**Realistic ceiling:** T4-LLM recovers cases where the element's stable attributes (aria-label, testId, role) changed but the semantic intent is still inferable. It does NOT recover elements that no longer exist or pages that require a login flow to reach.

---

## Existing Baseline (do not rebuild)

- `POST /api/heal` — receives `{ locatorId, profile, domCandidates, keyword, pageUrl, stepOrder }` from generated spec
- `healingEngine.scoreCandidates()` — T3 similarity scoring, threshold 75, returns `ScoredCandidate[]`
- `HealingProposal` — written to `data/proposals/<id>.json`, surfaced in Locator Health → Proposals tab
- `nlProvider.ts` — multi-provider LLM client (Anthropic, OpenAI, Groq, Gemini, Ollama, compatible)
- `AppSettings` in `src/data/types.ts` — already stores `nlProvider`, `nlApiKey`, `nlModel`, `nlBaseUrl`
- `06-locators.js` — Proposals tab renders locatorName, old/new selector, confidence, status, approve/reject actions

---

## Architecture

### Cascade (unchanged from T3's perspective)

```
POST /api/heal
│
├─ T3: scoreCandidates(profile, domCandidates, keyword)
│   ├─ score ≥ 75  →  auto-apply  →  res.json({ selector, autoApplied: true })
│   └─ score < 75 OR no candidates
│       ├─ Write T3 HealingProposal (pending-review, source: 't3')
│       └─ res.json({ selector: best, autoApplied: false, proposalId })
│
└─ setImmediate(() => runT4Heal(...))   ← fires AFTER response is sent
    ├─ T4LlmConfig not configured or enabled=false  →  return (silent skip)
    ├─ Page mismatch check  →  'mismatch'  →  return (log t4Skip)
    ├─ Build prompt (t4HealPrompt.ts)
    ├─ nlProvider call with timeoutMs (default 10 000)
    │   └─ timeout / error  →  log, return
    ├─ Parse JSON response
    ├─ Gate: syntax valid + interactionType compatible
    │   └─ fail  →  log gate rejection, return
    └─ Write T4 HealingProposal (pending-review, source: 't4-llm', t4Meta: {...})
```

**Invariants:**
- T4 never auto-applies — always `pending-review`
- T4 never adds latency to the test run (`setImmediate` after `res.json`)
- Every failure path returns silently — never throws, never halts
- T3 and T4 proposals coexist in `data/proposals/` — SDET sees both

---

## New / Modified Files

### New: `src/utils/t4HealPrompt.ts`

Pure function — builds the LLM prompt. No side effects, independently testable.

```typescript
export interface T4PromptParams {
  profile:       HealingProfile;
  candidates:    ScoredCandidate[];   // top-3 from T3 (may be empty)
  keyword:       string;              // FILL, CLICK, SELECT, etc.
  pageKey:       string | null;       // stored URL from locator record
  currentUrl:    string;              // page URL at heal time
  pageMatch:     'match' | 'partial' | 'mismatch';
}

export function buildT4Prompt(params: T4PromptParams): string
```

Prompt structure (~350 tokens):
```
You are a test automation locator recovery assistant.

## Element Fingerprint (recorded when test was written)
- Tag:        {tag}
- Role:       {role}
- Aria-label: {ariaLabel}
- Text:       {text}
- Test-id:    {testId}
- Classes:    {classes}
- Parent:     {parentTag}#{parentId}
- Keyword:    {keyword}  ← interaction type required

## Page URL
{currentUrl}
[WARNING: element was recorded on {pageKey} — page may differ]  ← only if partial match

## T3 Similarity Candidates (scored but below threshold)
1. {selector}  — score {n}/100  ({top dimension})
...
[omitted if candidatesConsidered = 0]

## Task
Suggest the single best CSS or XPath selector to uniquely identify this element.
The element must support interaction type: {keyword}.

Return JSON only:
{
  "selector": "...",
  "selectorType": "css" | "xpath",
  "confidence": 0.0–1.0,
  "reasoning": "one sentence explaining the choice"
}
```

---

### New: `src/utils/t4HealEngine.ts`

Async orchestrator. Exports one function — fire-and-forget, never throws.

```typescript
export interface T4HealParams {
  locatorId:    string;
  projectId:    string;
  profile:      HealingProfile;
  candidates:   ScoredCandidate[];
  keyword:      string;
  pageKey:      string | null;
  currentUrl:   string;
  stepOrder:    number;
  locatorName:  string;
  oldSelector:  string;
  oldSelectorType: string;
}

export async function runT4Heal(params: T4HealParams): Promise<void>
```

Internal flow:
1. Load `t4LlmConfig` from settings — if absent or `enabled: false`, return
2. `classifyPageMatch(pageKey, currentUrl)` — if `'mismatch'`, log and return
3. `buildT4Prompt(...)` from `t4HealPrompt.ts`
4. `callNlProvider(config, prompt)` with `AbortController` + `timeoutMs`
5. Parse JSON response — if invalid, log and return
6. Syntax check: try `new RegExp(selector)` or CSS parse — if throws, log and return
7. Interaction-type gate: `isCompatible(keyword, classifyElement(selectorType))` — if false, log and return
8. Write `HealingProposal` to `data/proposals/<id>.json` with `source: 't4-llm'` and full `t4Meta`

---

### Modified: `src/ui/routes/healing.routes.ts`

After `res.json(...)` in the `POST /api/heal` handler, add:

```typescript
// T4-LLM: fire async AFTER response — never blocks test run
setImmediate(() => {
  runT4Heal({
    locatorId, projectId, profile: event.profile,
    candidates: scored.slice(0, 3),
    keyword:      event.keyword,
    pageKey:      locEntry?.pageKey ?? null,
    currentUrl:   event.pageUrl ?? '',
    stepOrder,
    locatorName:  locEntry?.name ?? locatorId,
    oldSelector:  locEntry?.selector ?? '',
    oldSelectorType: locEntry?.selectorType ?? 'css',
  }).catch(() => {/* swallow — already logged inside runT4Heal */});
});
```

No other changes to the route. Response shape unchanged.

---

### Modified: `src/data/types.ts`

**Add to `HealingProposal`:**

```typescript
// Phase 3: proposal source + T4-LLM audit metadata
source?:  't3' | 't4-llm';       // undefined → treated as 't3' for backwards compat
t4Meta?: {
  model:                 string;   // e.g. 'claude-haiku-4-5'
  provider:              string;   // e.g. 'anthropic'
  reasoning:             string;   // LLM's plain-English explanation
  llmConfidence:         number;   // 0–1 self-reported by LLM
  durationMs:            number;   // LLM response time ms
  candidatesConsidered:  number;   // 0–3 T3 candidates sent as context
  pageMatch:             'match' | 'partial';  // 'mismatch' never reaches here (skipped)
  gateResult: {
    syntaxValid:               boolean;
    interactionTypeCompatible: boolean;
  };
};
```

**Add to `AppSettings`:**

```typescript
t4LlmConfig?: {
  enabled:     boolean;
  provider:    string;    // NlProviderType
  apiKey?:     string;
  model?:      string;    // default: 'claude-haiku-4-5' (anthropic) / 'gpt-4o-mini' (openai)
  baseUrl?:    string;
  timeoutMs?:  number;    // default: 10000
};
```

---

### Modified: `src/ui/public/js/06-locators.js`

**Proposals table — new column and badge:**

Add a `Source` column between `Locator Name` and `Old Selector`:

```
📊 T3 Similarity          ← source: 't3' or undefined
🤖 AI · claude-haiku      ← source: 't4-llm', shows model name
```

**Confidence display for T4 proposals:**
- Show T3 similarity score as `62/100 (T3)` 
- Show LLM confidence alongside: `· 0.87 (AI)`

**"Why?" tooltip on T4 proposals:**
- Hover/click expands `t4Meta.reasoning` in a tooltip or inline row
- "matched by aria-label 'Save changes' — same label present in fingerprint"

**Page mismatch warning badge:**
- If `t4Meta.pageMatch === 'partial'`: `⚠ Page path matched (different params)` shown as amber chip next to source badge

**Response time chip:**
- `⚡ 1.2s` shown in source column for T4 proposals (from `t4Meta.durationMs`)

**Gate result row (expandable):**
- `✅ Syntax valid · ✅ Interaction type: fillable`
- Only shown on T4 proposals in the expanded detail view

**Settings page — T4 LLM Config section:**

New section below existing NL Provider settings:

```
T4 Healing AI (separate from NL suggestions)
┌─────────────────────────────────────────────┐
│ ☑ Enable T4-LLM healing                     │
│ Provider: [anthropic ▾]                     │
│ Model:    [claude-haiku-4-5        ]        │
│ API Key:  [••••••••••••••••••••••• ]        │
│ Timeout:  [10    ] seconds                  │
└─────────────────────────────────────────────┘
```

---

## Page Context Guard

```typescript
// src/utils/t4HealEngine.ts
function classifyPageMatch(
  stored:  string | null,
  current: string,
): 'match' | 'partial' | 'mismatch' {
  if (!stored) return 'partial';              // no stored pageKey → allow with warning
  try {
    const s = new URL(stored);
    const c = new URL(current);
    if (s.hostname !== c.hostname) return 'mismatch';
    // Normalise dynamic segments: /patients/123 → /patients/:id
    const norm = (p: string) => p.replace(/\/[0-9a-f-]{8,}|\d+/g, '/:id');
    return norm(s.pathname) === norm(c.pathname) ? 'partial' : 'mismatch';
  } catch {
    return 'partial';                         // malformed URL → allow with warning
  }
}
```

- `'match'` (same URL exactly) — T4 fires, no warning
- `'partial'` (same route pattern, different params) — T4 fires, `⚠ Page path matched` badge in UI
- `'mismatch'` (different hostname or route) — T4 skipped, `t4Skip: 'page-mismatch'` logged, zero LLM cost

---

## Error Handling Matrix

| Scenario | Behaviour | Logged |
|---|---|---|
| `t4LlmConfig` absent / `enabled: false` | Silent skip | No |
| Page mismatch | Skip, `t4Skip: page-mismatch` | Yes (debug) |
| LLM timeout (> `timeoutMs`) | Skip, T3 proposal stands | Yes (warn) |
| LLM returns invalid JSON | Skip | Yes (warn) |
| Selector fails syntax check | Skip, gate rejection detail | Yes (info) |
| Selector fails interaction-type gate | Skip, gate rejection detail | Yes (info) |
| Proposal write fails (disk full etc.) | Log error, swallow | Yes (error) |
| All good | Write T4 proposal to disk | Yes (info) |

---

## Testing Strategy

### `src/utils/__tests__/t4HealPrompt.test.ts`
- Prompt with 3 T3 candidates includes candidate selectors and scores
- Prompt with 0 candidates omits the candidates section
- Prompt includes `pageKey` warning when `pageMatch === 'partial'`
- Prompt does NOT include warning when `pageMatch === 'match'`
- All 22 `HealingProfile` fields surface in prompt (no silent omissions)

### `src/utils/__tests__/t4HealEngine.test.ts`
All with mocked `nlProvider` and mocked `fs.writeFileSync`:
- Returns immediately when `t4LlmConfig` is absent
- Returns immediately when `enabled: false`
- Skips and logs when page is `'mismatch'`
- Skips and logs on LLM timeout
- Skips and logs on invalid JSON response
- Skips and logs when selector fails syntax gate
- Skips and logs when selector fails interaction-type gate
- Writes correct `HealingProposal` with `source: 't4-llm'` and full `t4Meta` on success
- `t4Meta.candidatesConsidered` is 0 when no T3 candidates passed
- `t4Meta.pageMatch` is `'partial'` when route matches but params differ

### `src/ui/routes/__tests__/healing.routes.test.ts`
- `POST /api/heal` response is unchanged (no new fields in response body)
- `setImmediate` callback fires after response (spy on `runT4Heal`)
- Route does not await T4 (response time unaffected by mock slow LLM)

---

## What is NOT in this spec

- T5-Vision (screenshot-based matching) — separate Phase 3b spec
- T4 auto-apply (always `pending-review` — human must approve)
- LLM retry logic (one attempt, fail fast)
- T4 for non-CLICK/FILL/SELECT keywords (ASSERT, UPLOAD, etc. — same pipeline, no exclusion)
- Rate limiting / cost tracking — deferred to Phase 3b settings
- Bulk T4 re-run for existing pending proposals — deferred

---

## Implementation Notes (resolved during design)

### 1. `pageUrl` must be added to the heal payload

**Confirmed:** `codegenGenerator.ts` line ~2129 sends:
```typescript
body: JSON.stringify({ locatorId, profile, candidates, stepOrder, keyword, runId })
```
`pageUrl` is absent. Implementation must add `pageUrl: page.url()` to this JSON body and add `pageUrl?: string` to the `POST /api/heal` route handler. This is a non-breaking additive change — existing specs without `pageUrl` treat it as empty string → `classifyPageMatch` returns `'partial'` → T4 fires with warning.

### 2. Interaction-type gate for T4 (selector-string only, no live DOM)

T4 only has the LLM-returned selector string + `selectorType`, not a live DOM element. The gate uses a **selector-pattern approximation**:

```typescript
function approximateInteractionClass(selector: string, selectorType: string): string[] {
  if (selectorType === 'role' && /textbox|combobox|spinbutton/.test(selector)) return ['fillable'];
  if (selectorType === 'label') return ['fillable'];
  if (/input\[type=.?(checkbox|radio)/.test(selector)) return ['checkable'];
  if (/input(?!\[type=.?(button|submit|hidden))/.test(selector)) return ['fillable'];
  if (/select\b/.test(selector)) return ['selectable'];
  if (/textarea/.test(selector)) return ['fillable'];
  return ['clickable'];   // default — buttons, divs, links
}
```

This is explicitly approximate — a false positive (wrong class) results in a skipped T4, which is safe (T3 proposal still exists). Log the approximation decision in `t4Meta`.

### 3. Settings UI

The admin settings page (`15-settings.js`) uses bespoke HTML sections — there is no generic section builder. The T4 config section needs its own HTML block in the settings template, matching the existing NL Provider section pattern.
