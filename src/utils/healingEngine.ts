/**
 * healingEngine.ts — QA Agent Platform Self-Healing Locator Engine (T3)
 *
 * Weighted similarity scoring between a stored HealingProfile and
 * serialised DOM candidates captured via page.evaluate() in the spec.
 *
 * Scoring weights (total max = 62 → normalised to 0–100):
 *   testId      → 10   (strongest signal — intentionally stable)
 *   ariaLabel   →  9
 *   text        →  8
 *   role        →  7
 *   placeholder →  7   (very stable for inputs — primary identifier for most form fields)
 *   name        →  6   (form name attribute — highly stable HTML contract)
 *   class       →  5   (at least one class token must match)
 *   id          →  4   (stable static IDs only; compared profile.id vs candidate.id)
 *   parentTag   →  3
 *   domDepth    →  2   (proximity — within ±2 levels)
 *   siblingIdx  →  1   (proximity — within ±2 positions)
 * total max     = 62 → normalised to 0–100
 *
 * Auto-apply threshold: score ≥ 75  → T3 auto-heal
 * Human review:         score < 75  → T4 Proposal card
 * ASSERT steps:         ALWAYS T4   regardless of score
 */

import { HealingProfile, LocatorAlternative } from '../data/types';
import { isCompatible } from './interactionType';

export const T3_AUTO_THRESHOLD = 75;   // scores ≥ this → auto-apply
export const WEIGHTS = {
  testId:      10,
  ariaLabel:    9,
  text:         8,
  role:         7,
  placeholder:  7,  // very stable for inputs — primary identifier for most form fields
  name:         6,  // form name attribute — highly stable HTML contract
  class:        5,
  id:           4,
  parentTag:    3,
  domDepth:     2,
  siblingIdx:   1,
};
export const MAX_SCORE = Object.values(WEIGHTS).reduce((a, b) => a + b, 0); // 62

// ── DOM candidate shape (serialised from page.evaluate in spec) ───────────────
export interface DomCandidate {
  tag:          string;
  id:           string | null;
  testId:       string | null;
  ariaLabel:    string | null;
  role:         string | null;
  text:         string | null;
  classes:      string[];
  placeholder:  string | null;
  name:         string | null;
  parentTag:    string | null;
  parentId:     string | null;
  parentClass:  string | null;
  domDepth:     number;
  siblingIndex: number;
  // Selector strings (built client-side for efficiency)
  cssSelector:  string;   // unique CSS path built by scanner
  xpathSelector?: string; // semantic XPath if available
  // Phase 0: interaction classes for the heal-safety type gate (fillable/clickable/selectable/checkable)
  interactionClasses?: string[];
  // Phase 1b-ii: shadow-hosted candidate. When set, cssSelector is the inner-relative path.
  // Full locator: `${shadowHostSelector} >>> ${cssSelector}` with selectorType 'shadow-css'
  shadowHostSelector?: string | null;
  // Phase 1c WP-3: '#outer >> #inner' path from the main frame to the candidate's frame.
  // Frame Context Invariant: null ⇔ main frame; only the existing '>>' chain format is
  // permitted (no alternate encoding). All selector fields above stay FRAME-RELATIVE —
  // the frame path lives exclusively in this field. Field absent (undefined) = candidate
  // produced by a pre-WP-3 scanner; consumers must not assume main frame in that case.
  frameChain?: string | null;
  // Phase 2: widget pattern rule detected by the widget engine (e.g. 'TOGGLE', 'DATEPICKER')
  widgetRule?: string | null;
}

// ── Scoring result ────────────────────────────────────────────────────────────
export interface ScoredCandidate {
  candidate:    DomCandidate;
  rawScore:     number;   // 0–49
  score:        number;   // 0–100 normalised
  breakdown:    Record<string, number>;  // per-dimension scores for explainability
  bestSelector: string;
  bestType:     string;
  wScore?:      number;   // Phase 2: widget pattern match bonus (tiebreaker only)
}

// ── String similarity helpers ─────────────────────────────────────────────────

/** Normalise a string for comparison: lowercase, collapse whitespace. */
function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** True if two strings match (normalised). */
function strMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = norm(a), nb = norm(b);
  return !!na && !!nb && na === nb;
}

/** True if two text values are similar enough (one contains the other, min 4 chars). */
function textSimilar(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = norm(a), nb = norm(b);
  if (!na || !nb || na.length < 3 || nb.length < 3) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.includes(na)) return true;
  if (nb.length >= 4 && na.includes(nb)) return true;
  return false;
}

/** True if at least one class token matches between two class arrays. */
function classOverlap(a: string[], b: string[]): boolean {
  if (!a?.length || !b?.length) return false;
  const setA = new Set(a.map(c => c.toLowerCase()));
  return b.some(c => setA.has(c.toLowerCase()));
}

// ── Main scoring function ─────────────────────────────────────────────────────
export function scoreCandidate(
  profile:   HealingProfile,
  candidate: DomCandidate,
): ScoredCandidate {
  const bd: Record<string, number> = {};
  let raw = 0;

  // 1. testId — strongest signal
  if (profile.testId && strMatch(profile.testId, candidate.testId)) {
    bd.testId = WEIGHTS.testId; raw += WEIGHTS.testId;
  } else { bd.testId = 0; }

  // 2. ariaLabel
  if (profile.ariaLabel && strMatch(profile.ariaLabel, candidate.ariaLabel)) {
    bd.ariaLabel = WEIGHTS.ariaLabel; raw += WEIGHTS.ariaLabel;
  } else { bd.ariaLabel = 0; }

  // 3. text — partial match allowed
  if (profile.text && textSimilar(profile.text, candidate.text)) {
    bd.text = WEIGHTS.text; raw += WEIGHTS.text;
  } else { bd.text = 0; }

  // 4. role
  if (profile.role && strMatch(profile.role, candidate.role)) {
    bd.role = WEIGHTS.role; raw += WEIGHTS.role;
  } else { bd.role = 0; }

  // 5. placeholder — strong stable signal for form inputs
  if (profile.placeholder && strMatch(profile.placeholder, candidate.placeholder)) {
    bd.placeholder = WEIGHTS.placeholder; raw += WEIGHTS.placeholder;
  } else { bd.placeholder = 0; }

  // 6. name — form field name attribute (highly stable HTML contract)
  if (profile.name && strMatch(profile.name, candidate.name)) {
    bd.name = WEIGHTS.name; raw += WEIGHTS.name;
  } else { bd.name = 0; }

  // 7. class — at least one token overlap
  if (profile.classes?.length && classOverlap(profile.classes, candidate.classes)) {
    bd.class = WEIGHTS.class; raw += WEIGHTS.class;
  } else { bd.class = 0; }

  // 8. id — compare profile.id against candidate.id (was bugged: compared candidate to itself)
  // Only award when profile recorded a stable id and candidate id matches it
  if (profile.testId == null && profile.id && strMatch(profile.id, candidate.id) && candidate.id) {
    bd.id = WEIGHTS.id; raw += WEIGHTS.id;
  } else { bd.id = 0; }

  // 9. parentTag
  if (profile.parentTag && strMatch(profile.parentTag, candidate.parentTag)) {
    bd.parentTag = WEIGHTS.parentTag; raw += WEIGHTS.parentTag;
  } else { bd.parentTag = 0; }

  // 10. domDepth — within ±2 levels
  if (Math.abs(profile.domDepth - candidate.domDepth) <= 2) {
    bd.domDepth = WEIGHTS.domDepth; raw += WEIGHTS.domDepth;
  } else { bd.domDepth = 0; }

  // 11. siblingIndex — within ±2 positions
  if (Math.abs(profile.siblingIndex - candidate.siblingIndex) <= 2) {
    bd.siblingIdx = WEIGHTS.siblingIdx; raw += WEIGHTS.siblingIdx;
  } else { bd.siblingIdx = 0; }

  const score = Math.round((raw / MAX_SCORE) * 100);

  // Pick the best selector to use for the healed locator
  const { bestSelector, bestType } = pickBestSelector(candidate);

  return { candidate, rawScore: raw, score, breakdown: bd, bestSelector, bestType };
}

// ── Selector picker — choose the most stable available selector ───────────────
function pickBestSelector(c: DomCandidate): { bestSelector: string; bestType: string } {
  const sh = c.shadowHostSelector ?? null;

  // Playwright-native locators pierce shadow roots automatically — no CSS wrapping needed
  if (c.testId)    return { bestSelector: c.testId,    bestType: 'testid' };
  if (c.ariaLabel) {
    const role = c.role || c.tag || 'generic';
    return { bestSelector: `${role}:${c.ariaLabel}`, bestType: 'role' };
  }
  if (c.role && c.text) return { bestSelector: `${c.role}:${c.text}`, bestType: 'role' };
  if (c.placeholder)    return { bestSelector: c.placeholder, bestType: 'placeholder' };

  // CSS / XPath locators do NOT pierce shadow DOM — wrap when shadow-hosted
  if (c.id && c.id.length > 1) {
    const inner = `#${c.id}`;
    return sh
      ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
      : { bestSelector: inner,                bestType: 'css' };
  }
  if (c.name) {
    const inner = `${c.tag}[name="${c.name}"]`;
    return sh
      ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
      : { bestSelector: inner,                bestType: 'name' };
  }
  // XPath cannot pierce shadow DOM — skip when shadow-hosted, fall to cssSelector
  if (c.xpathSelector && !sh) return { bestSelector: c.xpathSelector, bestType: 'xpath' };
  // cssSelector last resort — guard against empty/null
  const innerCss = c.cssSelector || c.tag || 'unknown';
  return sh
    ? { bestSelector: `${sh} >>> ${innerCss}`, bestType: 'shadow-css' }
    : { bestSelector: innerCss,                bestType: 'css' };
}

// ── Score a batch and return ranked results ───────────────────────────────────
// OLD (no type gate — allowed FILL to heal onto a <button>, bug D1):
// export function scoreCandidates(
//   profile: HealingProfile,
//   candidates: DomCandidate[],
// ): ScoredCandidate[] {
//   return candidates
//     .map(c => scoreCandidate(profile, c))
//     .sort((a, b) => b.score - a.score);
// }
export function scoreCandidates(
  profile: HealingProfile,
  candidates: DomCandidate[],
  keyword?: string,
): ScoredCandidate[] {
  // Phase 0 heal-safety: drop candidates whose interaction class can't satisfy the
  // step's keyword (e.g. FILL must never heal to a <button>). Omitted/relaxed keyword -> no gate.
  const gated = keyword
    ? candidates.filter(c => isCompatible(keyword, c.interactionClasses))
    : candidates;

  let scored = gated.map(c => scoreCandidate(profile, c));

  // Phase 2: If the profile has a widgetRule, give a soft wScore bonus to candidates
  // that share the same rule. This is a tiebreaker ONLY — it does NOT modify effectiveScore
  // or the 0-100 normalised band. All candidates are still returned (no hard filter).
  if (profile.widgetRule) {
    scored = scored.map(s => ({
      ...s,
      wScore: s.candidate.widgetRule === profile.widgetRule ? 1 : (s.wScore ?? 0),
    }));
  }

  return scored.sort((a, b) => {
    const scoreDiff = b.score - a.score;
    if (scoreDiff !== 0) return scoreDiff;
    return (b.wScore ?? 0) - (a.wScore ?? 0);
  });
}

// ── Build a LocatorAlternative from a scored candidate (for Repo update) ──────
export function toLocatorAlternative(sc: ScoredCandidate): LocatorAlternative {
  return {
    selector:     sc.bestSelector,
    selectorType: sc.bestType,
    confidence:   sc.score,
  };
}

// Phase 0: element interaction classifier, shared between the DOM scanner (embedded below)
// and its unit test. Browser-side function (uses tagName/getAttribute/isContentEditable).
export const ELEMENT_CLASSIFY_FN = `
function clsOf(el) {
  var out = [];
  var tag = (el.tagName || '').toLowerCase();
  var type = (el.getAttribute('type') || '').toLowerCase();
  var role = (el.getAttribute('role') || '').toLowerCase();
  var FILL = ['','text','email','password','search','tel','url','number','date','datetime-local','month','week','time'];
  if ((tag === 'input' && FILL.indexOf(type) !== -1) || tag === 'textarea' || el.isContentEditable) out.push('fillable');
  if (tag === 'input' && type === 'file') { if (out.indexOf('fillable') === -1) out.push('fillable'); }
  if (tag === 'select' || role === 'combobox' || role === 'listbox') out.push('selectable');
  if ((tag === 'input' && (type === 'checkbox' || type === 'radio')) || role === 'checkbox' || role === 'radio' || role === 'switch') out.push('checkable');
  if (tag === 'button' || (tag === 'a' && el.getAttribute('href') != null) || tag === 'summary' ||
      role === 'button' || role === 'link' || role === 'menuitem' || role === 'tab' ||
      (tag === 'input' && ['button','submit','reset','image'].indexOf(type) !== -1) ||
      (tag === 'label' && el.getAttribute('for') != null) || el.getAttribute('onclick') != null || el.getAttribute('tabindex') != null) out.push('clickable');
  return out;
}`.trim();

// ── DOM scanner script injected into spec via page.evaluate() ─────────────────
// Returns a plain function string to be embedded in the generated spec.
// Must be a named function (NOT an IIFE) so Node.js does not invoke it at
// module load time — it is only executed inside page.evaluate() in the browser.
// ── Phase 1c WP-3: frame-scan configuration + frame-chain canonicalization ────
// Budgets are named constants per the frozen WP-3 design (2026-07-13) — never
// inline these numbers at call sites. Baked into generated specs at generation time.
export const FRAME_SCAN_BUDGETS = {
  MAIN_REGULAR:       500,   // unchanged Phase 1b-ii main-frame budget
  MAIN_SHADOW:        300,   // unchanged Phase 1b-ii shadow ceiling (L1 cap 200 within)
  CHILD_REGULAR:      200,   // per child frame
  CHILD_SHADOW:       100,   // per child frame
  MAX_FRAME_DEPTH:    3,     // main frame = depth 0; children scanned to depth 3
  MAX_FRAMES_SCANNED: 10,    // total child frames per scan (visible, same-origin only)
  TOTAL_SCAN_CEILING: 2000,  // hard cap across all frames; main frame always completes first
} as const;

// Frame Chain Canonicalization (frozen WP-3 invariant): before persisting or
// comparing a frameChain — trim every segment, collapse repeated separators
// (drop empty segments), and return null when nothing remains.
// '#a  >>   #b' → '#a >> #b'; '' / '>>' / null / undefined → null.
export function canonicalizeFrameChain(chain: string | null | undefined): string | null {
  if (chain == null) return null;
  const segments = String(chain).split('>>').map(s => s.trim()).filter(Boolean);
  return segments.length ? segments.join(' >> ') : null;
}

export const DOM_SCANNER_IIFE = `
// OLD (pre-WP-3): function __qaDomScan() { — fixed 500/300 budgets, main-frame only caller
// WP-3: optional budget override ({ regular, shadow }) so callers can scan child frames
// with reduced budgets. No frame logic lives in here — the IIFE stays document-scoped
// (frozen design principle 1); frame orchestration is caller-side (__scanAllFrames).
// Called with no argument, behavior is byte-identical to Phase 1b-ii.
function __qaDomScan(budget) {
  const DYNAMIC_ID = [
    /^ember\\d+$/i, /^mat-.+-\\d+$/i, /^:\\w+:$/,
    /^ng-.+-\\d+$/i,
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
    /^\\d+$/, /^[a-z]+-\\d{4,}$/i, /^__/,
  ];
  function isDynId(id) { return !id || DYNAMIC_ID.some(rx => rx.test(id)); }

  function buildCss(el) {
    const parts = [];
    let node = el;
    while (node && node !== document.body && node.nodeType === 1) {
      const tag = node.tagName.toLowerCase();
      const id  = node.id && !isDynId(node.id) ? '#' + node.id : null;
      if (id) { parts.unshift(id); break; }
      const idx = Array.from(node.parentElement?.children || []).indexOf(node) + 1;
      parts.unshift(idx > 1 ? tag + ':nth-child(' + idx + ')' : tag);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function getDepth(el) {
    let d = 0, n = el;
    while (n && n !== document.body) { d++; n = n.parentElement; }
    return d;
  }

  function getText(el) {
    const t = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ');
    return t && t.length >= 2 && t.length <= 100 ? t : null;
  }

  function filterClasses(el) {
    return Array.from(el.classList)
      .filter(c => c && c.length >= 2 && c.length <= 50 && !/^\\d+$/.test(c) && !/[a-f0-9]{6,}/.test(c))
      .slice(0, 8);
  }

  ${ELEMENT_CLASSIFY_FN}

  const INTERACTIVE = 'button,a,input:not([type="hidden"]),select,textarea,[role],[data-testid],[aria-label]';
  // WP-3 budget override — defaults preserve Phase 1b-ii behavior (500 regular, 300 shadow).
  // WP-7B: shadow budget is now a SINGLE GLOBAL cap (SHADOW_TOTAL) per scan; the old L1
  // sub-cap (SHADOW_L1) and per-level/per-host caps were removed (frozen Rule 2).
  // OLD (pre-WP-7B): var SHADOW_L1 = SHADOW_TOTAL < 200 ? SHADOW_TOTAL : 200;
  var REG_LIMIT    = (budget && budget.regular) || 500;
  var SHADOW_TOTAL = (budget && budget.shadow)  || 300;
  // OLD: const nodes = Array.from(document.querySelectorAll(INTERACTIVE)).slice(0, 500);
  const nodes = Array.from(document.querySelectorAll(INTERACTIVE)).slice(0, REG_LIMIT);

  // ── Shadow DOM piercing (Phase 1b-ii — one level only) ──────────────────
  function bestHostSel(host) {
    var dt = host.getAttribute && host.getAttribute('data-testid');
    if (dt) return '[data-testid="' + dt.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
    if (host.id && !isDynId(host.id)) return '#' + host.id;
    return null;
  }

  var allEls = document.querySelectorAll('*');
  var hasShadow = false;
  for (var i = 0; i < allEls.length; i++) {
    if (allEls[i].shadowRoot) { hasShadow = true; break; }
  }

  // ── Shadow DOM piercing — WP-7B: generalized N-level pre-order DFS ─────────────
  // OLD (Phase 1b-ii): two hand-unrolled blocks (L1 depth-1 + L2 depth-2) with per-level
  // host caps (50 / 10) and per-host inner caps (20 / 10). WP-7B replaces both with one
  // recursive traversal that generalizes to arbitrary depth, honoring the frozen rules:
  //   R1 deterministic order  — hosts in document order, pre-order DFS
  //   R2 GLOBAL budget only   — SHADOW_TOTAL per scan; no per-recursion/per-host sub-budgets
  //   R3 mandatory host check — bestHostSel null → skip host AND its subtree (no fallback)
  //   R4 visited set          — never revisit a host (cheap cycle insurance)
  //   R5 pre-order            — a host's own inner candidates BEFORE descending
  //   R6 hard stop on exhaust — at SHADOW_TOTAL, stop discovering; no partial descent
  var shadowCandidates = [];
  if (hasShadow) {
    var __shadowVisited = (typeof WeakSet !== 'undefined') ? new WeakSet() : null;
    // Safety bound against pathological nesting (chains beyond this are too fragile to store).
    var MAX_SHADOW_DEPTH = (budget && budget.shadowDepth) || 10;
    var __walkShadow = function(root, chainSel, depth) {
      if (shadowCandidates.length >= SHADOW_TOTAL) return;                 // R6
      if (depth > MAX_SHADOW_DEPTH) return;
      var hostsHere = Array.from(root.querySelectorAll('*')).filter(function(el) { return !!el.shadowRoot; });
      for (var hi = 0; hi < hostsHere.length; hi++) {
        if (shadowCandidates.length >= SHADOW_TOTAL) return;               // R6
        var host = hostsHere[hi];
        if (__shadowVisited) { if (__shadowVisited.has(host)) continue; __shadowVisited.add(host); }  // R4
        var hostSel = bestHostSel(host);                                   // R3
        if (!hostSel) continue;                                            // unstable → skip host + subtree
        var fullChain = chainSel ? (chainSel + ' >>> ' + hostSel) : hostSel;
        var inner = Array.from(host.shadowRoot.querySelectorAll(INTERACTIVE));  // R5: own candidates first
        for (var ii = 0; ii < inner.length; ii++) {
          if (shadowCandidates.length >= SHADOW_TOTAL) return;            // R6
          shadowCandidates.push({ el: inner[ii], shadowHostSelector: fullChain });
        }
        __walkShadow(host.shadowRoot, fullChain, depth + 1);              // then descend (pre-order)
      }
    };
    __walkShadow(document, null, 1);
  }

  var shadowMapped = shadowCandidates.map(function(item) {
    var el = item.el;
    var parent = el.parentElement;
    var siblings = parent ? Array.from(parent.children) : [];
    var parentCls = parent && typeof parent.className === 'string'
      ? parent.className.split(/\\s+/).filter(function(c) { return c && c.length >= 2 && c.length <= 40; })[0] || null
      : null;
    return {
      tag:                el.tagName.toLowerCase(),
      id:                 (el.id && !isDynId(el.id)) ? el.id : null,
      testId:             el.getAttribute('data-testid') || null,
      ariaLabel:          el.getAttribute('aria-label') || null,
      role:               el.getAttribute('role') || null,
      text:               getText(el),
      classes:            filterClasses(el),
      placeholder:        el.getAttribute('placeholder') || null,
      name:               el.getAttribute('name') || null,
      parentTag:          parent ? parent.tagName.toLowerCase() : null,
      parentId:           (parent && parent.id && !isDynId(parent.id)) ? parent.id : null,
      parentClass:        parentCls,
      domDepth:           getDepth(el),
      siblingIndex:       siblings.indexOf(el),
      cssSelector:        buildCss(el),
      xpathSelector:      null,
      shadowHostSelector: item.shadowHostSelector,
      interactionClasses: clsOf(el),
    };
  });

  return nodes.map(function(el) {
    var parent = el.parentElement;
    var siblings = parent ? Array.from(parent.children) : [];
    var parentCls = parent && typeof parent.className === 'string'
      ? parent.className.split(/\\s+/).filter(function(c) { return c && c.length >= 2 && c.length <= 40; })[0] || null
      : null;
    return {
      tag:          el.tagName.toLowerCase(),
      id:           (el.id && !isDynId(el.id)) ? el.id : null,
      testId:       el.getAttribute('data-testid') || null,
      ariaLabel:    el.getAttribute('aria-label') || null,
      role:         el.getAttribute('role') || null,
      text:         getText(el),
      classes:      filterClasses(el),
      placeholder:  el.getAttribute('placeholder') || null,
      name:         el.getAttribute('name') || null,
      parentTag:    parent ? parent.tagName.toLowerCase() : null,
      parentId:     (parent && parent.id && !isDynId(parent.id)) ? parent.id : null,
      parentClass:  parentCls,
      domDepth:     getDepth(el),
      siblingIndex: siblings.indexOf(el),
      cssSelector:  buildCss(el),
      interactionClasses: clsOf(el),
    };
  }).concat(shadowMapped);
}
`.trim();
