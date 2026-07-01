import * as fs from 'fs';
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

const SETTINGS = 'settings';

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
  if (!required) return true;
  const classes = approximateInteractionClass(selector, selectorType);
  return classes.includes(required) || classes.includes('clickable');
}

// ── Main export ───────────────────────────────────────────────────────────────

export async function runT4Heal(params: T4HealParams): Promise<void> {
  const { locatorId, projectId, profile, candidates, keyword, pageKey, currentUrl,
          stepOrder, locatorName, oldSelector, oldSelectorType } = params;

  // 1. Load settings — check if T4 is configured and enabled
  const settings = readAll<AppSettings>(SETTINGS)[0];
  const cfg = (settings as any)?.t4LlmConfig;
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
      if (!parsed.selector.startsWith('/') && !parsed.selector.startsWith('(') && !parsed.selector.startsWith('.')) {
        throw new Error('invalid xpath start');
      }
    } else {
      if (/[<>]/.test(parsed.selector)) throw new Error('invalid css: angle brackets');
      if ((parsed.selector.match(/\[/g) || []).length !== (parsed.selector.match(/\]/g) || []).length) {
        throw new Error('invalid css: unbalanced brackets');
      }
    }
    syntaxValid = true;
  } catch (err) {
    logger.info(`[t4] syntax gate fail locator=${locatorId}: ${(err as Error).message}`);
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
    const dir = path.join(process.cwd(), 'data', 'proposals');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${proposalId}.json`), JSON.stringify(proposal, null, 2));
    logger.info(`[t4] proposal written locator=${locatorId} selector=${parsed.selector} confidence=${parsed.confidence}`);
  } catch (err) {
    logger.error(`[t4] write error locator=${locatorId}: ${(err as Error).message}`);
  }
}
