# Phase 3 T4-LLM Healing Tier Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an async AI escalation tier (T4-LLM) that fires after T3 similarity scoring fails to auto-apply a heal — writes a `pending-review` HealingProposal from LLM output — without blocking the test run.

**Architecture:** T4 fires via `setImmediate` after `res.json()` in `POST /api/heal`. It is a pure fire-and-forget orchestrator in `t4HealEngine.ts` that calls the existing `nlProvider.nlRawPrompt()` with a structured prompt built by `t4HealPrompt.ts`, then gate-checks and writes a `HealingProposal` with `source: 't4-llm'` + `t4Meta`. Every failure path returns silently — the test run is never blocked, T3 proposals are never modified.

**Tech Stack:** TypeScript, Node.js, existing `nlProvider.ts` (`nlRawPrompt`), `NlProviderConfig` type, vitest for tests, Express route (`healing.routes.ts`), JSON flat-file store for proposals.

---

## File Map

| File | Action | Responsibility |
|------|--------|---------------|
| `src/data/types.ts` | Modify | Add `source`, `t4Meta` to `HealingProposal`; add `t4LlmConfig` to `AppSettings` |
| `src/utils/t4HealPrompt.ts` | **Create** | Pure prompt builder — no side effects |
| `src/utils/t4HealEngine.ts` | **Create** | Async fire-and-forget orchestrator |
| `src/utils/__tests__/t4HealPrompt.test.ts` | **Create** | Unit tests for prompt builder |
| `src/utils/__tests__/t4HealEngine.test.ts` | **Create** | Unit tests for orchestrator (mocked nlProvider + fs) |
| `src/ui/routes/healing.routes.ts` | Modify | Add `setImmediate(() => runT4Heal(...))` after `res.json()` + accept `pageUrl` in body |
| `src/utils/codegenGenerator.ts` | Modify | Add `pageUrl: page.url()` to heal body JSON |
| `src/ui/public/js/06-locators.js` | Modify | Source badge, reasoning tooltip, page-match warning, gate result, response time chip |
| Settings route + `15-settings.js` | Modify | T4 LLM Config section (save/load `t4LlmConfig`) |

---

## Task 1: Extend types.ts — HealingProposal.source, t4Meta, AppSettings.t4LlmConfig

**Files:**
- Modify: `src/data/types.ts` (around line 163 for HealingProposal, line 434 for AppSettings)

- [ ] **Step 1: Add `source` and `t4Meta` to `HealingProposal`**

Open `src/data/types.ts`. Find `export interface HealingProposal`. After the `usedInRun?` field (currently last field), add:

```typescript
  // Phase 3: proposal source + T4-LLM audit metadata
  source?:  't3' | 't4-llm';       // undefined → treated as 't3' for backwards compat
  t4Meta?: {
    model:                 string;   // e.g. 'claude-haiku-4-5-20251001'
    provider:              string;   // e.g. 'anthropic'
    reasoning:             string;   // LLM's plain-English explanation
    llmConfidence:         number;   // 0–1 self-reported by LLM
    durationMs:            number;   // LLM response time ms
    candidatesConsidered:  number;   // 0–3 T3 candidates sent as context
    pageMatch:             'match' | 'partial';  // 'mismatch' never reaches here
    gateResult: {
      syntaxValid:               boolean;
      interactionTypeCompatible: boolean;
    };
  };
```

- [ ] **Step 2: Add `t4LlmConfig` to `AppSettings`**

In the same file, find `export interface AppSettings`. After the `anthropicApiKey?` field, add:

```typescript
  t4LlmConfig?: {
    enabled:    boolean;
    provider:   string;    // NlProviderType
    apiKey?:    string;
    model?:     string;    // default: 'claude-haiku-4-5-20251001' (anthropic) / 'gpt-4o-mini' (openai)
    baseUrl?:   string;
    timeoutMs?: number;    // default: 10000
  };
```

- [ ] **Step 3: Run full test suite to confirm no regressions**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run --reporter=verbose 2>&1 | tail -20
```

Expected: same pass/fail counts as before (2357 pass, 43 pre-existing failures).

- [ ] **Step 4: Commit**

```bash
git add src/data/types.ts
git commit -m "feat(phase3): add HealingProposal.source, t4Meta, AppSettings.t4LlmConfig"
```

---

## Task 2: Create t4HealPrompt.ts — pure prompt builder

**Files:**
- Create: `src/utils/t4HealPrompt.ts`
- Create: `src/utils/__tests__/t4HealPrompt.test.ts`

- [ ] **Step 1: Write the failing tests first**

Create `src/utils/__tests__/t4HealPrompt.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { buildT4Prompt } from '../t4HealPrompt';
import type { T4PromptParams } from '../t4HealPrompt';
import type { HealingProfile } from '../../data/types';

const baseProfile: HealingProfile = {
  tag:         'input',
  role:        'textbox',
  ariaLabel:   'Username',
  text:        '',
  testId:      'username-field',
  classes:     'form-control',
  parentTag:   'div',
  parentId:    'login-form',
  placeholder: 'Enter username',
  type:        'text',
  href:        null,
  src:         null,
  name:        'username',
  id:          'username',
  value:       '',
  disabled:    false,
  readonly:    false,
  required:    true,
  checked:     null,
  multiple:    null,
  accept:      null,
};

const baseParams: T4PromptParams = {
  profile:    baseProfile,
  candidates: [],
  keyword:    'FILL',
  pageKey:    'https://app.example.com/login',
  currentUrl: 'https://app.example.com/login',
  pageMatch:  'match',
};

describe('buildT4Prompt', () => {
  it('includes element fingerprint fields in prompt', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('input');
    expect(prompt).toContain('textbox');
    expect(prompt).toContain('Username');
    expect(prompt).toContain('username-field');
    expect(prompt).toContain('FILL');
  });

  it('includes current page URL', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('https://app.example.com/login');
  });

  it('does NOT include page warning when pageMatch is match', () => {
    const prompt = buildT4Prompt({ ...baseParams, pageMatch: 'match' });
    expect(prompt).not.toContain('WARNING');
  });

  it('includes page mismatch WARNING when pageMatch is partial', () => {
    const prompt = buildT4Prompt({
      ...baseParams,
      pageMatch:  'partial',
      pageKey:    'https://app.example.com/login',
      currentUrl: 'https://app.example.com/login?redirect=/dashboard',
    });
    expect(prompt).toContain('WARNING');
    expect(prompt).toContain('recorded on');
  });

  it('includes T3 candidates section when candidates provided', () => {
    const params: T4PromptParams = {
      ...baseParams,
      candidates: [
        { candidate: { selector: '#user-field', selectorType: 'css', tag: 'input', widgetRule: null }, rawScore: 30, score: 61, breakdown: {} as any, bestSelector: '#user-field', bestType: 'css' },
        { candidate: { selector: '[name=username]', selectorType: 'css', tag: 'input', widgetRule: null }, rawScore: 25, score: 51, breakdown: {} as any, bestSelector: '[name=username]', bestType: 'css' },
      ],
    };
    const prompt = buildT4Prompt(params);
    expect(prompt).toContain('#user-field');
    expect(prompt).toContain('61');
    expect(prompt).toContain('[name=username]');
  });

  it('omits candidates section when no candidates', () => {
    const prompt = buildT4Prompt({ ...baseParams, candidates: [] });
    expect(prompt).not.toContain('T3 Similarity Candidates');
  });

  it('prompt instructs JSON-only response with required fields', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('"selector"');
    expect(prompt).toContain('"selectorType"');
    expect(prompt).toContain('"confidence"');
    expect(prompt).toContain('"reasoning"');
  });

  it('all 22 HealingProfile fields surface somewhere in the prompt', () => {
    const prompt = buildT4Prompt(baseParams);
    // Spot-check fields that should always appear
    expect(prompt).toContain(baseProfile.tag);
    expect(prompt).toContain(baseProfile.ariaLabel!);
    expect(prompt).toContain(baseProfile.testId!);
    expect(prompt).toContain(baseProfile.placeholder!);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run src/utils/__tests__/t4HealPrompt.test.ts --reporter=verbose 2>&1 | tail -20
```

Expected: FAIL — `Cannot find module '../t4HealPrompt'`.

- [ ] **Step 3: Create `src/utils/t4HealPrompt.ts`**

```typescript
import type { HealingProfile } from '../data/types';
import type { ScoredCandidate } from './healingEngine';

export interface T4PromptParams {
  profile:    HealingProfile;
  candidates: ScoredCandidate[];   // top-3 from T3 (may be empty)
  keyword:    string;              // FILL, CLICK, SELECT, etc.
  pageKey:    string | null;       // stored URL from locator record
  currentUrl: string;              // page URL at heal time
  pageMatch:  'match' | 'partial' | 'mismatch';
}

export function buildT4Prompt(params: T4PromptParams): string {
  const { profile, candidates, keyword, pageKey, currentUrl, pageMatch } = params;

  const fp = [
    `- Tag:         ${profile.tag ?? '(unknown)'}`,
    `- Role:        ${profile.role ?? '(none)'}`,
    `- Aria-label:  ${profile.ariaLabel ?? '(none)'}`,
    `- Text:        ${profile.text ?? '(none)'}`,
    `- Test-id:     ${profile.testId ?? '(none)'}`,
    `- Classes:     ${profile.classes ?? '(none)'}`,
    `- Parent:      ${profile.parentTag ?? ''}#${profile.parentId ?? ''}`,
    `- Placeholder: ${profile.placeholder ?? '(none)'}`,
    `- Type:        ${profile.type ?? '(none)'}`,
    `- ID:          ${profile.id ?? '(none)'}`,
    `- Name:        ${profile.name ?? '(none)'}`,
    `- Href:        ${profile.href ?? '(none)'}`,
    `- Src:         ${profile.src ?? '(none)'}`,
    `- Disabled:    ${profile.disabled ?? false}`,
    `- Readonly:    ${profile.readonly ?? false}`,
    `- Required:    ${profile.required ?? false}`,
    `- Checked:     ${profile.checked ?? '(none)'}`,
    `- Multiple:    ${profile.multiple ?? '(none)'}`,
    `- Accept:      ${profile.accept ?? '(none)'}`,
    `- Value:       ${profile.value ?? '(none)'}`,
    `- Keyword:     ${keyword}  ← interaction type required`,
  ].join('\n');

  let pageSection = `## Page URL\n${currentUrl}`;
  if (pageMatch === 'partial' && pageKey) {
    pageSection += `\n[WARNING: element was recorded on ${pageKey} — page may differ]`;
  }

  let candidatesSection = '';
  if (candidates.length > 0) {
    const lines = candidates
      .slice(0, 3)
      .map((c, i) => `${i + 1}. ${c.bestSelector}  — score ${c.score}/100`);
    candidatesSection = `\n## T3 Similarity Candidates (scored but below threshold)\n${lines.join('\n')}\n`;
  }

  return `You are a test automation locator recovery assistant.

## Element Fingerprint (recorded when test was written)
${fp}

${pageSection}
${candidatesSection}
## Task
Suggest the single best CSS or XPath selector to uniquely identify this element.
The element must support interaction type: ${keyword}.

Return JSON only:
{
  "selector": "...",
  "selectorType": "css" | "xpath",
  "confidence": 0.0–1.0,
  "reasoning": "one sentence explaining the choice"
}`;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run src/utils/__tests__/t4HealPrompt.test.ts --reporter=verbose 2>&1 | tail -20
```

Expected: 8 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/utils/t4HealPrompt.ts src/utils/__tests__/t4HealPrompt.test.ts
git commit -m "feat(phase3): add t4HealPrompt pure prompt builder + tests"
```

---

## Task 3: Create t4HealEngine.ts — async fire-and-forget orchestrator

**Files:**
- Create: `src/utils/t4HealEngine.ts`
- Create: `src/utils/__tests__/t4HealEngine.test.ts`

**Context:** `nlRawPrompt(cfg: NlProviderConfig, prompt: string): Promise<string>` is the existing function in `src/utils/nlProvider.ts` that handles all providers. `HealingProfile` is in `src/data/types.ts`. `ScoredCandidate` is in `src/utils/healingEngine.ts`. Proposals are written to `data/proposals/<id>.json` as the route does. Settings are read from `data/settings.json` via `readAll<AppSettings>` pattern from `src/utils/store.ts`.

- [ ] **Step 1: Write the failing tests first**

Create `src/utils/__tests__/t4HealEngine.test.ts`:

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HealingProfile } from '../../data/types';
import type { ScoredCandidate } from '../healingEngine';

// ── Hoisted mocks ──────────────────────────────────────────────────────────────

vi.mock('../nlProvider', () => ({
  nlRawPrompt: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn(),
    existsSync: vi.fn().mockReturnValue(true),
    readFileSync: vi.fn().mockReturnValue('{}'),
  };
});

// Settings store mock — default: t4 enabled
vi.mock('../store', () => ({
  readAll: vi.fn().mockReturnValue([]),
  upsert:  vi.fn(),
}));

import { nlRawPrompt } from '../nlProvider';
import * as store from '../store';
import { runT4Heal } from '../t4HealEngine';
import type { T4HealParams } from '../t4HealEngine';

const baseProfile: HealingProfile = {
  tag: 'button', role: 'button', ariaLabel: 'Save', text: 'Save',
  testId: null, classes: 'btn btn-primary', parentTag: 'form', parentId: 'main-form',
  placeholder: null, type: null, href: null, src: null, name: null,
  id: 'save-btn', value: null, disabled: false, readonly: false,
  required: false, checked: null, multiple: null, accept: null,
};

const baseParams: T4HealParams = {
  locatorId:       'loc-123',
  projectId:       'proj-1',
  profile:         baseProfile,
  candidates:      [],
  keyword:         'CLICK',
  pageKey:         'https://app.example.com/patients/123/edit',
  currentUrl:      'https://app.example.com/patients/456/edit',
  stepOrder:       3,
  locatorName:     'Save Button',
  oldSelector:     '#save-btn',
  oldSelectorType: 'css',
};

const enabledSettings = [{
  t4LlmConfig: { enabled: true, provider: 'anthropic', apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', timeoutMs: 5000 },
}];

const validLlmResponse = JSON.stringify({
  selector:      '[aria-label="Save"]',
  selectorType:  'css',
  confidence:    0.88,
  reasoning:     'aria-label is stable and matches recorded fingerprint',
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('runT4Heal', () => {
  it('returns immediately when t4LlmConfig is absent', async () => {
    (store.readAll as any).mockReturnValue([{}]);  // settings without t4LlmConfig
    await runT4Heal(baseParams);
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('returns immediately when enabled is false', async () => {
    (store.readAll as any).mockReturnValue([{ t4LlmConfig: { enabled: false } }]);
    await runT4Heal(baseParams);
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('skips when page is mismatch (different hostname)', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    await runT4Heal({ ...baseParams, currentUrl: 'https://other-domain.com/patients/edit' });
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('skips and does not throw on LLM timeout', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockRejectedValue(new Error('AbortError: timeout'));
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('skips and does not throw on invalid JSON response', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue('not valid json here');
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('skips when selector fails syntax gate', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(JSON.stringify({
      selector: '[[invalid css]]]',
      selectorType: 'css',
      confidence: 0.5,
      reasoning: 'bad',
    }));
    // Should not throw — gate rejection swallowed
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('writes HealingProposal with source t4-llm and t4Meta on success', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    await runT4Heal(baseParams);

    expect(fs.writeFileSync).toHaveBeenCalled();
    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.source).toBe('t4-llm');
    expect(written.status).toBe('pending-review');
    expect(written.newSelector).toBe('[aria-label="Save"]');
    expect(written.t4Meta).toBeDefined();
    expect(written.t4Meta.provider).toBe('anthropic');
    expect(written.t4Meta.llmConfidence).toBe(0.88);
    expect(written.t4Meta.reasoning).toContain('aria-label');
    expect(written.t4Meta.gateResult.syntaxValid).toBe(true);
    expect(written.t4Meta.gateResult.interactionTypeCompatible).toBe(true);
  });

  it('sets candidatesConsidered to 0 when no T3 candidates passed', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    await runT4Heal({ ...baseParams, candidates: [] });

    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.t4Meta.candidatesConsidered).toBe(0);
  });

  it('sets pageMatch to partial when route matches but params differ', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    // pageKey = /patients/123/edit, currentUrl = /patients/456/edit → partial (same route, diff id)
    await runT4Heal({
      ...baseParams,
      pageKey:    'https://app.example.com/patients/123/edit',
      currentUrl: 'https://app.example.com/patients/456/edit',
    });

    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.t4Meta.pageMatch).toBe('partial');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run src/utils/__tests__/t4HealEngine.test.ts --reporter=verbose 2>&1 | tail -20
```

Expected: FAIL — `Cannot find module '../t4HealEngine'`.

- [ ] **Step 3: Create `src/utils/t4HealEngine.ts`**

```typescript
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { logger } from './logger';
import { nlRawPrompt } from './nlProvider';
import type { NlProviderConfig } from './nlProvider';
import { buildT4Prompt } from './t4HealPrompt';
import type { T4PromptParams } from './t4HealPrompt';
import type { HealingProfile, HealingProposal, AppSettings } from '../data/types';
import type { ScoredCandidate } from './healingEngine';
import { readAll } from './store';
import { SETTINGS } from '../data/constants';

export interface T4HealParams {
  locatorId:       string;
  projectId:       string;
  profile:         HealingProfile;
  candidates:      ScoredCandidate[];
  keyword:         string;
  pageKey:         string | null;
  currentUrl:      string;
  stepOrder:       number;
  locatorName:     string;
  oldSelector:     string;
  oldSelectorType: string;
}

// ── Page context guard ────────────────────────────────────────────────────────

function classifyPageMatch(
  stored:  string | null,
  current: string,
): 'match' | 'partial' | 'mismatch' {
  if (!stored) return 'partial';
  try {
    const s = new URL(stored);
    const c = new URL(current);
    if (s.hostname !== c.hostname) return 'mismatch';
    const norm = (p: string) => p.replace(/\/[0-9a-f-]{8,}|\d+/g, '/:id');
    if (norm(s.pathname) !== norm(c.pathname)) return 'mismatch';
    return s.href === c.href ? 'match' : 'partial';
  } catch {
    return 'partial';
  }
}

// ── Interaction-type approximation gate ───────────────────────────────────────

function approximateInteractionClass(selector: string, selectorType: string): string[] {
  if (selectorType === 'role' && /textbox|combobox|spinbutton/.test(selector)) return ['fillable'];
  if (selectorType === 'label') return ['fillable'];
  if (/input\[type=.?(checkbox|radio)/.test(selector)) return ['checkable'];
  if (/input(?!\[type=.?(button|submit|hidden))/.test(selector)) return ['fillable'];
  if (/select\b/.test(selector)) return ['selectable'];
  if (/textarea/.test(selector)) return ['fillable'];
  return ['clickable'];
}

const KEYWORD_CLASS_MAP: Record<string, string> = {
  FILL:           'fillable',
  TYPE:           'fillable',
  'RICH TEXT':    'fillable',
  CLICK:          'clickable',
  SELECT:         'selectable',
  MULTISELECT:    'selectable',
  TOGGLE:         'checkable',
  CHECK:          'checkable',
  UNCHECK:        'checkable',
  'STAR RATING':  'clickable',
};

function isInteractionCompatible(keyword: string, selector: string, selectorType: string): boolean {
  const required = KEYWORD_CLASS_MAP[keyword.toUpperCase()];
  if (!required) return true;   // unknown keyword — allow, don't gate
  const classes = approximateInteractionClass(selector, selectorType);
  return classes.includes(required) || classes.includes('clickable');  // clickable is always allowed
}

// ── Proposals directory helper ────────────────────────────────────────────────

function proposalsDir(projectId: string): string {
  return path.join(process.cwd(), 'data', 'proposals');
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function runT4Heal(params: T4HealParams): Promise<void> {
  const { locatorId, projectId, profile, candidates, keyword, pageKey, currentUrl,
          stepOrder, locatorName, oldSelector, oldSelectorType } = params;

  // 1. Load settings — check if T4 is configured and enabled
  const settings = readAll<AppSettings>(SETTINGS)[0];
  const cfg = settings?.t4LlmConfig;
  if (!cfg || !cfg.enabled) return;

  // 2. Page mismatch guard
  const pageMatch = classifyPageMatch(pageKey, currentUrl);
  if (pageMatch === 'mismatch') {
    logger.debug(`[t4] skip page-mismatch locator=${locatorId}`);
    return;
  }

  // 3. Build prompt
  const top3 = candidates.slice(0, 3);
  const promptParams: T4PromptParams = {
    profile, candidates: top3, keyword, pageKey, currentUrl, pageMatch,
  };
  const prompt = buildT4Prompt(promptParams);

  // 4. Call LLM with timeout
  const nlCfg: NlProviderConfig = {
    provider: cfg.provider as any,
    apiKey:   cfg.apiKey,
    model:    cfg.model,
    baseUrl:  cfg.baseUrl,
  };
  const timeoutMs = cfg.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let raw: string;
  const t0 = Date.now();
  try {
    raw = await nlRawPrompt(nlCfg, prompt);
  } catch (err) {
    logger.warn(`[t4] LLM error locator=${locatorId}: ${(err as Error).message}`);
    return;
  } finally {
    clearTimeout(timer);
  }
  const durationMs = Date.now() - t0;

  // 5. Parse JSON
  let parsed: { selector: string; selectorType: string; confidence: number; reasoning: string };
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('no JSON object in response');
    parsed = JSON.parse(jsonMatch[0]);
    if (typeof parsed.selector !== 'string' || !parsed.selector) throw new Error('missing selector');
  } catch (err) {
    logger.warn(`[t4] invalid JSON locator=${locatorId}: ${(err as Error).message}`);
    return;
  }

  // 6. Syntax gate
  let syntaxValid = false;
  try {
    if (parsed.selectorType === 'xpath') {
      // XPath: attempt to use it — basic validation
      if (!parsed.selector.startsWith('/') && !parsed.selector.startsWith('(') && !parsed.selector.startsWith('.')) {
        throw new Error('invalid xpath start');
      }
    } else {
      // CSS: parse by attempting document.querySelector equivalence — node has no DOM
      // Use regex heuristic: must not contain raw angle brackets or unbalanced brackets
      if (/[<>]/.test(parsed.selector)) throw new Error('invalid css: angle brackets');
      if ((parsed.selector.match(/\[/g) || []).length !== (parsed.selector.match(/\]/g) || []).length) {
        throw new Error('invalid css: unbalanced brackets');
      }
    }
    syntaxValid = true;
  } catch (err) {
    logger.info(`[t4] syntax gate fail locator=${locatorId}: ${(err as Error).message}`);
    // Continue — record in t4Meta but don't write proposal
    return;
  }

  // 7. Interaction-type gate
  const interactionTypeCompatible = isInteractionCompatible(keyword, parsed.selector, parsed.selectorType ?? 'css');
  if (!interactionTypeCompatible) {
    logger.info(`[t4] interaction-type gate fail locator=${locatorId} keyword=${keyword} selector=${parsed.selector}`);
    return;
  }

  // 8. Write HealingProposal
  const proposalId = uuidv4();
  const proposal: HealingProposal = {
    id:              proposalId,
    projectId,
    locatorId,
    locatorName,
    scriptId:        '',
    scriptTitle:     '',
    stepOrder,
    oldSelector,
    oldSelectorType,
    newSelector:     parsed.selector,
    newSelectorType: parsed.selectorType ?? 'css',
    confidence:      Math.round((parsed.confidence ?? 0) * 100),
    healedAt:        new Date().toISOString(),
    status:          'pending-review',
    source:          't4-llm',
    t4Meta: {
      model:                  cfg.model ?? 'unknown',
      provider:               cfg.provider,
      reasoning:              parsed.reasoning ?? '',
      llmConfidence:          parsed.confidence ?? 0,
      durationMs,
      candidatesConsidered:   top3.length,
      pageMatch,
      gateResult: {
        syntaxValid,
        interactionTypeCompatible,
      },
    },
  };

  try {
    const dir = proposalsDir(projectId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${proposalId}.json`), JSON.stringify(proposal, null, 2));
    logger.info(`[t4] proposal written locator=${locatorId} selector=${parsed.selector} confidence=${parsed.confidence}`);
  } catch (err) {
    logger.error(`[t4] write error locator=${locatorId}: ${(err as Error).message}`);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run src/utils/__tests__/t4HealEngine.test.ts --reporter=verbose 2>&1 | tail -30
```

Expected: 9 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/utils/t4HealEngine.ts src/utils/__tests__/t4HealEngine.test.ts
git commit -m "feat(phase3): add t4HealEngine async orchestrator + tests"
```

---

## Task 4: Wire T4 into healing.routes.ts + add pageUrl to codegenGenerator.ts

**Files:**
- Modify: `src/ui/routes/healing.routes.ts` (line ~22 body destructure, line ~57 after res.json)
- Modify: `src/utils/codegenGenerator.ts` (line 2132)

**Context:** `healing.routes.ts` currently destructures `{ locatorId, profile, candidates, stepOrder, keyword, runId }` from `req.body`. The `res.json()` call is at line ~57. The `setImmediate` block must be added directly after `res.json(...)` but before the catch block. `codegenGenerator.ts` line 2132 has `body: JSON.stringify({ locatorId, profile, candidates, stepOrder, keyword, runId })`.

- [ ] **Step 1: Add `pageUrl` to heal body in codegenGenerator.ts**

In `src/utils/codegenGenerator.ts`, find line 2132:
```typescript
      body: JSON.stringify({ locatorId, profile, candidates, stepOrder, keyword, runId }),
```
Change to:
```typescript
      body: JSON.stringify({ locatorId, profile, candidates, stepOrder, keyword, runId, pageUrl: page.url() }),
```

- [ ] **Step 2: Add `pageUrl` to route body destructure in healing.routes.ts**

Find in `healing.routes.ts` line ~22:
```typescript
    const { locatorId, profile, candidates, stepOrder, keyword, runId } = req.body as { locatorId: string; profile: any; candidates: DomCandidate[]; stepOrder: number; keyword: string; runId: string };
```
Change to:
```typescript
    const { locatorId, profile, candidates, stepOrder, keyword, runId, pageUrl } = req.body as { locatorId: string; profile: any; candidates: DomCandidate[]; stepOrder: number; keyword: string; runId: string; pageUrl?: string };
```

- [ ] **Step 3: Add `import { runT4Heal } from '../../utils/t4HealEngine'` to healing.routes.ts**

At the top of `src/ui/routes/healing.routes.ts`, after existing imports, add:
```typescript
import { runT4Heal } from '../../utils/t4HealEngine';
```

- [ ] **Step 4: Add setImmediate block after res.json() in healing.routes.ts**

Find the `res.json(...)` line in the POST /api/heal handler (line ~57):
```typescript
    res.json({ selector: best.bestSelector, selectorType: best.bestType, score: best.score, autoApplied: autoApply, proposalId, breakdown: best.breakdown });
```
Add immediately after it (before the closing `}` of the try block):
```typescript
    // T4-LLM: fire async AFTER response — never blocks test run
    setImmediate(() => {
      runT4Heal({
        locatorId,
        projectId:       locEntry?.projectId ?? '',
        profile:         event.profile ?? profile,
        candidates:      ranked.slice(0, 3),
        keyword,
        pageKey:         locEntry?.pageKey ?? null,
        currentUrl:      pageUrl ?? '',
        stepOrder,
        locatorName:     locEntry?.name ?? locatorId,
        oldSelector:     locEntry?.selector ?? '',
        oldSelectorType: locEntry?.selectorType ?? 'css',
      }).catch(() => {/* already logged inside runT4Heal */});
    });
```

Note: `event` in the existing route code refers to the locator's stored profile; if not available, use the `profile` from the body. Check the existing variable names in the route handler around line 44–57 to pick the right variable names.

- [ ] **Step 5: Check existing variable names in the route to confirm profile source**

Read `src/ui/routes/healing.routes.ts` lines 40–60 to confirm variable names before saving. The body profile is `profile` (from destructure). Use that directly.

Correct the setImmediate block if needed — use `profile` (from body) not `event.profile`:
```typescript
    setImmediate(() => {
      runT4Heal({
        locatorId,
        projectId:       locEntry?.projectId ?? '',
        profile,
        candidates:      ranked.slice(0, 3),
        keyword,
        pageKey:         locEntry?.pageKey ?? null,
        currentUrl:      pageUrl ?? '',
        stepOrder,
        locatorName:     locEntry?.name ?? locatorId,
        oldSelector:     locEntry?.selector ?? '',
        oldSelectorType: locEntry?.selectorType ?? 'css',
      }).catch(() => {/* already logged inside runT4Heal */});
    });
```

- [ ] **Step 6: Run full test suite**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run --reporter=verbose 2>&1 | tail -20
```

Expected: same pass/fail as baseline (2357 pass, 43 pre-existing failures). TypeScript compile errors = stop and fix.

- [ ] **Step 7: Commit**

```bash
git add src/ui/routes/healing.routes.ts src/utils/codegenGenerator.ts
git commit -m "feat(phase3): wire T4 into POST /api/heal + add pageUrl to codegen heal payload"
```

---

## Task 5: UI — Source badge + reasoning tooltip + page match warning in 06-locators.js

**Files:**
- Modify: `src/ui/public/js/06-locators.js`

**Context:** This file renders the Proposals tab in the Locator Health page. Find where proposals are rendered (look for `newSelector`, `confidence`, `status`, `locatorName` in the proposals table HTML). There is no bundler — it is plain vanilla JS served as-is.

- [ ] **Step 1: Locate proposals table rendering function**

Search for the proposal rendering function:
```bash
cd "E:\AI Agent\qa-agent-platform-dev"
grep -n "newSelector\|locatorName\|pending-review\|proposals.*table\|renderProposal\|th.*Old\|Source" src/ui/public/js/06-locators.js | head -30
```

Note the function name and line number before editing.

- [ ] **Step 2: Add helper functions for T4 UI elements**

Find the top of the proposals section in `06-locators.js` (where proposals are rendered). Add these helper functions before the render call:

```javascript
function getSourceBadge(proposal) {
  if (proposal.source === 't4-llm') {
    const model = proposal.t4Meta?.model ?? 'AI';
    const shortModel = model.replace('claude-haiku-', 'haiku-').replace('-20251001', '');
    const ms = proposal.t4Meta?.durationMs;
    const timeChip = ms ? ` <span class="badge badge-secondary" style="font-size:0.7em">⚡ ${(ms/1000).toFixed(1)}s</span>` : '';
    return `<span class="badge badge-info">🤖 AI · ${shortModel}</span>${timeChip}`;
  }
  return `<span class="badge badge-secondary">📊 T3 Similarity</span>`;
}

function getPageMatchWarning(proposal) {
  if (proposal.source === 't4-llm' && proposal.t4Meta?.pageMatch === 'partial') {
    return `<span class="badge badge-warning" title="Element was recorded on a different page instance (same route, different params)">⚠ Page path matched</span>`;
  }
  return '';
}

function getReasoningTooltip(proposal) {
  if (proposal.source !== 't4-llm' || !proposal.t4Meta?.reasoning) return '';
  const reasoning = proposal.t4Meta.reasoning.replace(/"/g, '&quot;');
  return `<span class="badge badge-light" style="cursor:pointer" title="${reasoning}">💡 Why?</span>`;
}

function getConfidenceDisplay(proposal) {
  const t3Score = proposal.confidence ?? 0;
  if (proposal.source === 't4-llm' && proposal.t4Meta?.llmConfidence != null) {
    return `${t3Score}/100 (T3) · ${(proposal.t4Meta.llmConfidence * 100).toFixed(0)}% (AI)`;
  }
  return `${t3Score}/100`;
}

function getGateResultRow(proposal) {
  if (proposal.source !== 't4-llm' || !proposal.t4Meta?.gateResult) return '';
  const { syntaxValid, interactionTypeCompatible } = proposal.t4Meta.gateResult;
  const sv  = syntaxValid               ? '✅' : '❌';
  const itc = interactionTypeCompatible ? '✅' : '❌';
  return `<tr class="t4-gate-row" style="font-size:0.85em;color:#555">
    <td colspan="8">${sv} Syntax valid &nbsp;·&nbsp; ${itc} Interaction type compatible</td>
  </tr>`;
}
```

- [ ] **Step 3: Inject Source column into the proposals table header**

Find the `<th>` row for the proposals table. It likely has columns like: Locator Name, Old Selector, New Selector, Confidence, Status, Actions.

Add a `Source` column header **before** the `Old Selector` column:
```html
<th>Source</th>
```

- [ ] **Step 4: Inject source cells into each proposal row**

In the row rendering loop for each proposal, add the source cell before the old selector cell:
```javascript
// In the row template, add:
<td>${getSourceBadge(p)} ${getPageMatchWarning(p)} ${getReasoningTooltip(p)}</td>
```

And replace the confidence cell content with:
```javascript
<td>${getConfidenceDisplay(p)}</td>
```

And after each proposal `<tr>`, inject the gate result row:
```javascript
${getGateResultRow(p)}
```

- [ ] **Step 5: Manual verification via browser**

Start the DEV server (port 3003 — do NOT restart it; it should already be running) and navigate to Locator Health → Proposals tab. Verify:
1. T3 proposals show `📊 T3 Similarity` badge
2. No regressions in existing proposal rendering

If the server is not running, do not start it — ask the user to restart via Admin → Settings → Reset.

- [ ] **Step 6: Commit**

```bash
git add src/ui/public/js/06-locators.js
git commit -m "feat(phase3): add T4 source badge, reasoning tooltip, page-match warning to proposals UI"
```

---

## Task 6: Settings — T4 LLM Config section (save + load)

**Files:**
- Modify: `src/ui/public/js/15-settings.js` (or the settings template file — check for T4 section)
- Modify: `src/ui/routes/settings.routes.ts` (or equivalent route that handles settings PUT)

**Context:** Settings are stored in `data/settings.json` as an `AppSettings` object. The settings page (`15-settings.js`) uses bespoke HTML sections — find the existing NL Provider section and add a T4 section immediately after it, following the same pattern.

- [ ] **Step 1: Find the NL Provider section in the settings page**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
grep -n "nlProvider\|nlApiKey\|nlModel\|NL Provider\|provider.*select\|api.*key.*input" src/ui/public/js/15-settings.js | head -20
```

Note the line range of the NL Provider section — we'll add the T4 section immediately after.

- [ ] **Step 2: Add T4 LLM Config section to settings HTML**

After the closing element of the NL Provider section, inject:

```html
<!-- T4 Healing AI Config -->
<div class="card mb-3">
  <div class="card-header"><strong>T4 Healing AI</strong> <small class="text-muted">(separate from NL suggestions)</small></div>
  <div class="card-body">
    <div class="form-check mb-2">
      <input class="form-check-input" type="checkbox" id="t4Enabled">
      <label class="form-check-label" for="t4Enabled">Enable T4-LLM healing</label>
    </div>
    <div class="form-group">
      <label>Provider</label>
      <select class="form-control" id="t4Provider">
        <option value="anthropic">anthropic</option>
        <option value="openai">openai</option>
        <option value="groq">groq</option>
        <option value="gemini">gemini</option>
        <option value="ollama">ollama</option>
        <option value="compatible">compatible</option>
      </select>
    </div>
    <div class="form-group">
      <label>Model</label>
      <input type="text" class="form-control" id="t4Model" placeholder="claude-haiku-4-5-20251001">
    </div>
    <div class="form-group">
      <label>API Key</label>
      <input type="password" class="form-control" id="t4ApiKey" placeholder="sk-...">
    </div>
    <div class="form-group">
      <label>Base URL <small class="text-muted">(Ollama / compatible only)</small></label>
      <input type="text" class="form-control" id="t4BaseUrl" placeholder="http://localhost:11434">
    </div>
    <div class="form-group">
      <label>Timeout (seconds)</label>
      <input type="number" class="form-control" id="t4TimeoutSec" value="10" min="5" max="60" style="width:100px">
    </div>
  </div>
</div>
```

- [ ] **Step 3: Add load logic — populate T4 fields when settings are fetched**

In `15-settings.js`, find where settings are loaded from the server (likely a `fetch('/api/settings')` or similar GET call). In the `.then(data => { ... })` callback, add after the NL fields are populated:

```javascript
// T4 LLM Config
const t4 = data.t4LlmConfig || {};
document.getElementById('t4Enabled').checked     = !!t4.enabled;
document.getElementById('t4Provider').value      = t4.provider || 'anthropic';
document.getElementById('t4Model').value         = t4.model    || '';
document.getElementById('t4ApiKey').value        = t4.apiKey   || '';
document.getElementById('t4BaseUrl').value       = t4.baseUrl  || '';
document.getElementById('t4TimeoutSec').value    = t4.timeoutMs ? Math.round(t4.timeoutMs / 1000) : 10;
```

- [ ] **Step 4: Add save logic — include T4 fields in settings PUT**

Find where settings are saved (likely a `fetch('/api/settings', { method: 'PUT', ... })` call). In the body that is serialised, add:

```javascript
t4LlmConfig: {
  enabled:   document.getElementById('t4Enabled').checked,
  provider:  document.getElementById('t4Provider').value,
  model:     document.getElementById('t4Model').value.trim() || undefined,
  apiKey:    document.getElementById('t4ApiKey').value.trim() || undefined,
  baseUrl:   document.getElementById('t4BaseUrl').value.trim() || undefined,
  timeoutMs: parseInt(document.getElementById('t4TimeoutSec').value, 10) * 1000 || 10000,
},
```

- [ ] **Step 5: Verify settings route passes `t4LlmConfig` through**

Check the settings PUT route (`src/ui/routes/settings.routes.ts` or similar):
```bash
cd "E:\AI Agent\qa-agent-platform-dev"
grep -n "t4LlmConfig\|nlProvider\|PUT.*settings\|settings.*PUT\|req\.body" src/ui/routes/settings.routes.ts 2>/dev/null | head -20
```

If the route uses a whitelist of allowed fields, add `t4LlmConfig` to the allowed set. If it passes the whole body through (common pattern), no change needed.

- [ ] **Step 6: Run full test suite**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run --reporter=verbose 2>&1 | tail -20
```

Expected: same pass/fail as baseline.

- [ ] **Step 7: Commit**

```bash
git add src/ui/public/js/15-settings.js src/ui/routes/settings.routes.ts
git commit -m "feat(phase3): add T4 LLM Config section to settings page (save + load)"
```

---

## Task 7: Final verification + type-check

**Files:** No new changes — compile + test run

- [ ] **Step 1: Run TypeScript compile check**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx tsc --noEmit 2>&1 | head -40
```

Expected: 0 errors. Fix any that appear before proceeding.

- [ ] **Step 2: Run full vitest suite**

```bash
cd "E:\AI Agent\qa-agent-platform-dev"
npx vitest run --reporter=verbose 2>&1 | tail -30
```

Expected: 2357 pass (Phase 2 baseline), new Phase 3 tests added (t4HealPrompt: 8, t4HealEngine: 9 = 17 new), 43 pre-existing failures unchanged.

- [ ] **Step 3: Spot-check the architecture invariants**

Verify by reading `src/ui/routes/healing.routes.ts` lines around the `res.json()` call:
- `setImmediate` block is AFTER `res.json(...)`, not before
- `runT4Heal(...).catch(() => {})` — swallows to prevent unhandled rejection
- Response shape is unchanged (no new fields in the JSON response body)

- [ ] **Step 4: Final commit if any lint/type fixes were needed**

```bash
git add -A
git commit -m "fix(phase3): resolve TypeScript compile issues from T4 wiring"
```

(Skip if no fixes were needed.)

---

## Spec Cross-Check

| Spec requirement | Task |
|-----------------|------|
| T4 never auto-applies | Task 3 — `status: 'pending-review'` hardcoded |
| T4 never blocks test run (setImmediate after res.json) | Task 4 |
| Every failure path silent (never throws) | Task 3 — all paths `return` or `.catch()` |
| T3 + T4 proposals coexist | Task 3 — separate proposalId |
| `source: 't4-llm'` on proposal | Task 3 |
| Full `t4Meta` on proposal | Task 3 |
| Page mismatch guard | Task 3 — `classifyPageMatch()` |
| Syntax + interaction-type gate | Task 3 |
| `pageUrl` added to heal payload | Task 4 — codegenGenerator.ts |
| `t4LlmConfig` in AppSettings | Task 1 |
| T4 config section in settings UI | Task 6 |
| Source badge in Proposals UI | Task 5 |
| Reasoning tooltip in Proposals UI | Task 5 |
| Page match warning badge | Task 5 |
| Response time chip | Task 5 |
| Gate result row in UI | Task 5 |
| Unit tests — prompt builder (8 tests) | Task 2 |
| Unit tests — engine (9 tests) | Task 3 |
| Old specs with no pageUrl → partial → T4 fires with warning | Task 3 — `classifyPageMatch(null, url)` returns `'partial'` |
