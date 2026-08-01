/**
 * T3 Heal Agent POC — AX Snapshot + OpenCode (Kimi-K2.6)
 *
 * Proves: DOM snapshot + LLM can identify the correct element from a live
 * browser session and return a validated unique selector.
 *
 * Run: npx ts-node poc/heal-agent-poc.ts
 */

import { chromium, Page } from '@playwright/test';
import OpenAI from 'openai';
import * as fs   from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

// ── Config ────────────────────────────────────────────────────────────────────
const TARGET_URL   = 'https://selectorshub.com/xpath-practice-page/';
const PROJECT_ID   = '3e0ceb8c-02b3-498c-9933-be87cc6efef8';
const DATA_DIR     = path.resolve(__dirname, '../data');
const LLM_MODEL    = 'llama-3.3-70b-versatile';

// ── Groq client (OpenAI-compatible) ──────────────────────────────────────────
const openai = new OpenAI({
  apiKey:  process.env.GROQ_API_KEY!,
  baseURL: 'https://api.groq.com/openai/v1',
});

// ── Types ─────────────────────────────────────────────────────────────────────
interface Locator {
  id: string;
  name: string;
  projectId: string;
  selector: string;
  selectorType: string;
  healingProfile?: any;
  alternatives?: any[];
}

interface HealResult {
  name:        string;
  original:    string;
  healed:      string | null;
  selectorType: string | null;
  confidence:  number;
  count:       number;
  status:      string;
  snapMs:      number;
  geminiMs:    number;
  totalMs:     number;
  reasoning:   string;
}

// ── Build locator from selector + type (mirrors codegenGenerator __buildLoc) ──
async function buildLoc(page: Page, selector: string, selectorType: string) {
  switch (selectorType) {
    case 'placeholder': return page.getByPlaceholder(selector, { exact: true });
    case 'label':       return page.getByLabel(selector.replace(/^label:/, ''), { exact: true });
    case 'text':        return page.getByText(selector, { exact: true });
    case 'role': {
      const parts = selector.replace(/^role:/, '').split(':');
      return page.getByRole(parts[0] as any, parts[1] ? { name: parts[1], exact: true } : undefined);
    }
    case 'id':     return page.locator(`#${selector}`);
    case 'name':   return selector.includes('[name=') ? page.locator(selector) : page.locator(`[name="${selector}"]`);
    case 'testid': return page.getByTestId(selector);
    case 'nth': {
      const lastColon = selector.lastIndexOf(':');
      const sel = selector.slice(0, lastColon);
      const idx = parseInt(selector.slice(lastColon + 1), 10) || 0;
      return page.locator(sel).nth(idx);
    }
    case 'xpath':  return page.locator(selector);
    default:       return page.locator(selector);
  }
}

// ── Validate selector — returns element count ─────────────────────────────────
async function validateSelector(page: Page, selector: string, selectorType: string): Promise<number> {
  try {
    const loc = await buildLoc(page, selector, selectorType);
    return await loc.count();
  } catch {
    return 0;
  }
}

// ── Get AX snapshot from live page ────────────────────────────────────────────
async function getAXSnapshot(page: Page): Promise<string> {
  // Use page.evaluate to extract a semantic DOM snapshot:
  // Collects all interactive + labelled elements with their key attributes.
  // This is equivalent to what the AX tree provides for healing purposes.
  const elements = await (page as any).evaluate(() => {
    const results: any[] = [];
    const SELECTORS = 'input, textarea, select, button, a[href], [role], label, h1, h2, h3, h4, h5, h6, [placeholder], [aria-label], [data-testid]';
    document.querySelectorAll(SELECTORS).forEach((el: any, idx: number) => {
      if (idx > 300) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      results.push({
        tag:         el.tagName.toLowerCase(),
        type:        el.getAttribute('type') || null,
        id:          el.id || null,
        name:        el.getAttribute('name') || null,
        placeholder: el.getAttribute('placeholder') || null,
        ariaLabel:   el.getAttribute('aria-label') || null,
        role:        el.getAttribute('role') || null,
        testId:      el.getAttribute('data-testid') || null,
        text:        (el.innerText || el.textContent || '').trim().slice(0, 80) || null,
        forAttr:     el.getAttribute('for') || null,
        value:       el.getAttribute('value') || null,
        href:        el.getAttribute('href') ? el.getAttribute('href').slice(0, 60) : null,
        className:   el.className ? el.className.toString().split(' ').slice(0, 3).join(' ') : null,
      });
    });
    return results;
  });

  const snapshot = JSON.stringify(elements, null, 2);
  return snapshot.length > 8000 ? snapshot.slice(0, 8000) + '\n...[truncated]' : snapshot;
}

// ── Ask LLM (OpenCode / Kimi) ─────────────────────────────────────────────────
async function askLLM(
  profile: any,
  axSnapshot: string,
  keyword: string,
  originalSelector: string,
  originalType: string,
): Promise<{ selector: string; selectorType: string; confidence: number; reasoning: string } | null> {

  const prompt = `You are a Playwright test automation expert performing self-healing.

A locator has FAILED. The original broken selector was: "${originalSelector}" (type: ${originalType})
Action being performed: ${keyword}

ELEMENT PROFILE (captured at record time):
- tag: ${profile.tag}
- placeholder: ${profile.placeholder ?? 'null'}
- name attr: ${profile.name ?? 'null'}
- id attr: ${profile.id ?? 'null'}
- ariaLabel: ${profile.ariaLabel ?? 'null'}
- role: ${profile.role ?? 'null'}
- text content: ${profile.text ?? 'null'}
- type attr: ${profile.type ?? 'null'}
- parentTag: ${profile.parentTag ?? 'null'}
- siblingIndex: ${profile.siblingIndex ?? 'null'} (0-based position among siblings of same tag)
- domDepth: ${profile.domDepth ?? 'null'}

LIVE PAGE DOM SNAPSHOT (current state):
${axSnapshot}

Find the element in the snapshot that EXACTLY matches this profile — including its position when multiple similar elements exist.
Respond ONLY with this exact JSON (no markdown, no explanation outside JSON):
{
  "selector": "<selector value>",
  "selectorType": "<css|xpath|placeholder|label|text|role|id|name|nth>",
  "confidence": <0-100>,
  "reasoning": "<one sentence>"
}

Selector rules:
- placeholder → value is the EXACT placeholder text e.g. "Enter email"
- label       → value is the EXACT label text e.g. "Country"
- text        → value is the EXACT visible text content
- role        → value is "roleName:accessibleName" e.g. "button:Submit"
- id          → value is the id WITHOUT # e.g. "myId"
- name        → value is the name attribute value
- nth         → use when multiple identical elements exist; value is "cssSelector:index" e.g. "input.form-control:1" (0-based)
- css         → full CSS selector
- xpath       → full XPath

IMPORTANT RULES:
- If placeholder is not null → use selectorType=placeholder with that EXACT value
- If element has a unique label → use selectorType=label with EXACT label text
- If element has a unique stable id (not dynamic/numeric-only) → use selectorType=id with the id value (no #)
- If multiple elements share the same placeholder/name → use selectorType=nth with format "cssSelector:siblingIndex" (0-based) using the siblingIndex from the profile
- For checkboxes with dynamic ids like "ohrmList_chkSelectRecord_25" → extract the row number from the id and return selectorType=id with that id value directly
- selectorType=name: value must be JUST the name attribute value e.g. "email" NOT "[name='email']"
- selectorType=css: use double quotes inside e.g. input[name="email"] NOT single quotes
- NEVER return a selector that matches more than 1 element
- confidence=0 means you are guessing — still return your best guess
Prefer: id (stable) > placeholder > label > role > name > nth > css > xpath`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await openai.chat.completions.create({
        model:       LLM_MODEL,
        messages:    [{ role: 'user', content: prompt }],
        max_tokens:  300,
        temperature: 0,
      });
      const raw     = res.choices[0]?.message?.content?.trim() ?? '';
      const cleaned = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
      return JSON.parse(cleaned);
    } catch (e: any) {
      const msg = e?.message ?? '';
      if ((msg.includes('429') || msg.includes('rate')) && attempt < 3) {
        const wait = attempt * 5000;
        console.log(`   ⏳ Rate limit — retrying in ${wait / 1000}s (attempt ${attempt}/3)...`);
        await new Promise(r => setTimeout(r, wait));
        continue;
      }
      console.error('   ⚠ LLM error:', msg.slice(0, 150));
      return null;
    }
  }
  return null;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  // Load Selector Hub locators
  const allLocators: Locator[] = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, 'locators.json'), 'utf-8')
  );
  const locators = allLocators.filter(
    l => l.projectId === PROJECT_ID && l.healingProfile
  );

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' T3 HEAL AGENT POC — AX Snapshot + Gemini 2.0 Flash');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(` URL:      ${TARGET_URL}`);
  console.log(` Model:    ${LLM_MODEL} via OpenCode`);
  console.log(` Locators: ${locators.length}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  // Launch headed browser
  const browser = await chromium.launch({ headless: false, slowMo: 0 });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page    = await context.newPage();

  await page.goto(TARGET_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1500);

  // Capture AX snapshot ONCE (page is static — no need to re-snapshot per locator)
  console.log('📸 Capturing AX snapshot...');
  const snapStart  = Date.now();
  const axSnapshot = await getAXSnapshot(page);
  const snapMs     = Date.now() - snapStart;
  console.log(`   ✓ AX snapshot captured in ${snapMs}ms (${axSnapshot.length} chars)\n`);

  const results: HealResult[] = [];

  for (const loc of locators) {
    const profile  = loc.healingProfile;
    const keyword  = 'FILL';

    console.log(`┌─ ${loc.name}`);
    console.log(`│  Original : "${loc.selector}" (${loc.selectorType})`);
    console.log(`│  Profile  : tag=${profile.tag} placeholder="${profile.placeholder}" name="${profile.name ?? '-'}" id="${profile.id ?? '-'}"`);

    const t0 = Date.now();

    // Ask Gemini
    const geminiStart  = Date.now();
    const geminiResult = await askLLM(profile, axSnapshot, keyword, loc.selector, loc.selectorType);
    const geminiMs     = Date.now() - geminiStart;

    if (!geminiResult) {
      const r: HealResult = {
        name: loc.name, original: `${loc.selector} (${loc.selectorType})`,
        healed: null, selectorType: null, confidence: 0, count: 0,
        status: '❌ GEMINI_FAIL', snapMs, geminiMs, totalMs: Date.now() - t0, reasoning: '',
      };
      results.push(r);
      console.log(`└─ ❌ Gemini returned no usable result (${geminiMs}ms)\n`);
      continue;
    }

    console.log(`│  Gemini   : "${geminiResult.selector}" (${geminiResult.selectorType}) conf=${geminiResult.confidence}%`);
    console.log(`│  Reasoning: ${geminiResult.reasoning}`);

    // Validate
    const count    = await validateSelector(page, geminiResult.selector, geminiResult.selectorType);
    const totalMs  = Date.now() - t0;

    let status: string;
    if (count === 1)      status = '✅ HEALED';
    else if (count === 0) status = '❌ NOT_FOUND';
    else                  status = `⚠️  AMBIGUOUS (${count} matches)`;

    console.log(`└─ ${status} | count=${count} | gemini=${geminiMs}ms | total=${totalMs}ms\n`);

    results.push({
      name: loc.name,
      original:    `${loc.selector} (${loc.selectorType})`,
      healed:      geminiResult.selector,
      selectorType: geminiResult.selectorType,
      confidence:  geminiResult.confidence,
      count,
      status,
      snapMs,
      geminiMs,
      totalMs,
      reasoning:   geminiResult.reasoning,
    });

    // Throttle between calls
    await page.waitForTimeout(300);
  }

  await browser.close();

  // ── Print summary ───────────────────────────────────────────────────────────
  const healed    = results.filter(r => r.status.startsWith('✅')).length;
  const failed    = results.filter(r => r.status.startsWith('❌')).length;
  const ambiguous = results.filter(r => r.status.startsWith('⚠️')).length;
  const avgTime   = Math.round(results.reduce((s, r) => s + r.totalMs, 0) / results.length);
  const avgConf   = Math.round(results.filter(r => r.confidence).reduce((s, r) => s + r.confidence, 0) / (healed + ambiguous || 1));

  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(' FINAL RESULTS');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  for (const r of results) {
    const healedStr = r.healed ? `→ "${r.healed}" (${r.selectorType})` : '';
    console.log(`${r.status.padEnd(24)} ${r.name.padEnd(35)} ${healedStr}`);
  }
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(` ✅  Healed    : ${healed}/${results.length} (${Math.round(healed/results.length*100)}%)`);
  console.log(` ❌  Failed    : ${failed}/${results.length}`);
  console.log(` ⚠️   Ambiguous : ${ambiguous}/${results.length}`);
  console.log(` ⏱   Avg time  : ${avgTime}ms per locator`);
  console.log(` 🤖  Avg conf  : ${avgConf}%`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  // Write JSON report
  const reportPath = path.resolve(__dirname, 'poc-results.json');
  fs.writeFileSync(reportPath, JSON.stringify({ url: TARGET_URL, model: LLM_MODEL, snapMs, results }, null, 2));
  console.log(`📄 Full results saved to: ${reportPath}`);
}

main().catch(err => { console.error('POC Error:', err); process.exit(1); });
