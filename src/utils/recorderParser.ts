/**
 * recorderParser.ts — QA Agent Platform UI Recorder
 *
 * Receives a raw recorded event from recorder.js, resolves the locator
 * against the project's Locator Repository, auto-creates a new repo entry
 * if no match is found, and returns a fully-shaped ScriptStep.
 *
 * Called by the /api/recorder/step endpoint in server.ts.
 */

import { v4 as uuidv4 } from 'uuid';
import { readAll, upsert, LOCATORS } from '../data/store';
import type { Locator, ScriptStep, LocatorAlternative, HealingProfile, FrameworkHints, SignalMap, SignalCollectionMeta } from '../data/types';
import { buildWidgetEvidence } from '../widget/types/widgetEvidence';
import { analyzeWidget }       from '../widget/widgetAnalyzer';
import type { WidgetEvidence } from '../widget/types/widgetEvidence';
import type { WidgetModel }    from '../widget/types/widgetModel';

// ── Raw event shape posted by recorder.js ─────────────────────────────────────
export interface RecorderEvent {
  token:        string;
  stepNum:      number;
  eventType:    string;   // CLICK | FILL | SELECT | CHECK | UNCHECK | UPLOAD | GOTO |
                          // ACCEPT_ALERT | ACCEPT_DIALOG | HANDLE_PROMPT
  selector:     string;   // best CSS / XPath / testid selector derived by recorder
  selectorType: string;   // css | xpath | testid
  value:        string;
  smartName:    string;   // human-readable name derived from element attributes
  tagName:      string;
  url:          string;
  shadowPath?:  boolean;
  iframeSrc?:   string | null;
  // ── Self-Healing fields (recorder v4+) ─────────────────────────────────────
  healingProfile?:   HealingProfile;
  alternatives?:     LocatorAlternative[];
  importanceScore?:  number;
  pageKey?:          string;
  // ── v5 gap-fix fields ──────────────────────────────────────────────────────
  frameContext?:    { frameId: string | null; frameName: string | null; frameSrc: string | null } | null;
  iframeSelector?:  string | null;   // CSS selector for the <iframe> element e.g. 'iframe[src*="input-box"]'
  position?:        { x: number; y: number } | null;   // CLICK_AT_COORDS
  scrollPosition?:  { x: number; y: number } | null;   // SCROLL
  toSelector?:      string | null;                      // DRAG target selector
  toSelectorType?:  string | null;                      // DRAG target selectorType
  canvasDrag?:      { fromX: number; fromY: number; toX: number; toY: number } | null; // CANVAS_DRAG
  rfAction?:        Record<string, unknown> | null; // RF_* semantic payload
  enrichRfDrop?:    boolean;                        // true = update last RF_DROP_NODE step, not create new
  // ── Phase 2: Widget Pattern Engine ──────────────────────────────────────────
  widgetRule?:     string | null;
  frameworkHints?: FrameworkHints | null;
  // ── Phase 2: Signal Persistence ─────────────────────────────────────────────
  // Populated by content_script.js collectSignals() — undefined on pre-Phase-1 recordings.
  // Transport layer only — no field is read or interpreted until Phase 3.
  signals?:             SignalMap             | null;
  signalSchemaVersion?: number               | null;
  signalCollection?:    SignalCollectionMeta | null;
}

// ── Keyword mapping ───────────────────────────────────────────────────────────
const EVENT_TO_KEYWORD: Record<string, string> = {
  CLICK:          'CLICK',
  FILL:           'FILL',
  SELECT:         'SELECT',
  CHECK:          'CHECK',
  UNCHECK:        'UNCHECK',
  UPLOAD:         'UPLOAD FILE',
  FILE_CHOOSER:   'FILE CHOOSER',
  DATE_PICKER:    'DATE PICKER',
  GOTO:           'GOTO',
  ACCEPT_ALERT:   'ACCEPT ALERT',
  ACCEPT_DIALOG:  'ACCEPT DIALOG',
  HANDLE_PROMPT:  'HANDLE PROMPT',
  ASSERT_VISIBLE:  'ASSERT VISIBLE',  // auto-captured from flash/toast messages
  ASSERT_TOAST:    'ASSERT TOAST',    // CR4: auto-captured toast with text assertion
  ASSERT_TEXT:     'ASSERT TEXT',     // CR4: inline validation / field error message
  ASSERT_URL:      'ASSERT URL',      // CR4: auto-captured after SPA navigation
  // ── v5 new event types ────────────────────────────────────────────────────
  HOVER:           'HOVER',
  DBLCLICK:        'DBLCLICK',
  RIGHT_CLICK:     'RIGHT CLICK',
  PRESS_KEY:       'PRESS KEY',
  DRAG:            'DRAG DROP',
  SCROLL:          'SCROLL TO',
  CLICK_AT_COORDS: 'CLICK AT COORDS',
  SWITCH_FRAME:    'SWITCH FRAME',
  SWITCH_MAIN:     'SWITCH MAIN',   // auto-emitted by recorder when returning to main frame
  CANVAS_DRAG:     'CANVAS DRAG',
  // ── PrimeNG/Angular dropdown: direct single-step capture (RC2 fix, 2026-06-22) ─────────────
  COMBOBOX_SELECT: 'COMBOBOX SELECT',
  // ── React Flow semantic actions ───────────────────────────────────────────
  RF_NODE_DRAG:    'RF NODE DRAG',
  RF_CONNECT:      'RF CONNECT',
  RF_PAN:          'RF PAN',
  RF_DROP_NODE:    'RF DROP NODE',
};

// ── Locator Repository resolution ─────────────────────────────────────────────
/**
 * Normalise a selector for comparison: lowercase, collapse whitespace.
 */
function normalise(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

// HTML tag names — single-word names matching these are junk (icon tags, containers)
const JUNK_NAMES = new Set([
  'i', 'span', 'div', 'a', 'li', 'ul', 'button', 'input', 'form',
  'p', 'td', 'tr', 'th', 'img', 'svg', 'path', 'section', 'article',
  'header', 'footer', 'nav', 'main', 'aside',
]);

/**
 * Look up an existing Locator in the repo by selector (exact normalised match).
 */
function findLocatorBySelector(projectId: string, selector: string): Locator | undefined {
  if (!selector) return undefined;
  const norm = normalise(selector);
  return readAll<Locator>(LOCATORS).find(
    l => l.projectId === projectId && normalise(l.selector) === norm,
  );
}

/**
 * Look up an existing Locator by name (case-insensitive) within a project.
 * Used to avoid duplicate names from recorder auto-creates.
 */
function findLocatorByName(projectId: string, name: string): Locator | undefined {
  if (!name) return undefined;
  const norm = name.toLowerCase().trim();
  return readAll<Locator>(LOCATORS).find(
    l => l.projectId === projectId && l.name.toLowerCase().trim() === norm,
  );
}

/**
 * Convert a raw event type into a natural-language verb phrase.
 * Handles multi-word types like FILE_CHOOSER → "Choose File",
 * DATE_PICKER → "Set Date", ACCEPT_ALERT → "Accept Alert", etc.
 */
function eventTypeToVerb(eventType: string): string {
  const map: Record<string, string> = {
    CLICK:          'Click',
    FILL:           'Fill',
    SELECT:         'Select',
    CHECK:          'Check',
    UNCHECK:        'Uncheck',
    UPLOAD:         'Upload',
    FILE_CHOOSER:   'Choose File',
    DATE_PICKER:    'Set Date',
    GOTO:           'Navigate To',
    ACCEPT_ALERT:   'Accept Alert',
    ACCEPT_DIALOG:  'Accept Dialog',
    DISMISS_DIALOG: 'Dismiss Dialog',
    HANDLE_PROMPT:  'Handle Prompt',
    ASSERT_VISIBLE: 'Assert Visible',
    ASSERT_TOAST:   'Assert Toast',
    ASSERT_TEXT:    'Assert Text',
    ASSERT_URL:     'Assert URL',
    HOVER:           'Hover',
    FOCUS:           'Focus',
    DBLCLICK:        'Double Click',
    RIGHT_CLICK:     'Right Click',
    PRESS_KEY:       'Press Key',
    DRAG:            'Drag & Drop',
    SCROLL:          'Scroll',
    CLICK_AT_COORDS: 'Click At Coordinates',
    SWITCH_FRAME:    'Switch Frame',
    SWITCH_MAIN:     'Switch Main Frame',
    CANVAS_DRAG:     'Canvas Drag',
    RF_NODE_DRAG:    'RF Node Drag',
    RF_CONNECT:      'RF Connect Nodes',
    RF_PAN:          'RF Pan Canvas',
    RF_DROP_NODE:    'RF Drop Node',
  };
  if (map[eventType]) return map[eventType];
  // Generic: FILE_CHOOSER-style fallback → "File Chooser" (Title Case, underscores → spaces)
  return eventType
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Generate a clean, meaningful locator name.
 * Priority: verb-prefixed smartName > selector-derived > numbered fallback.
 * Filters out junk single-char / HTML-tag-only names.
 */
function buildLocatorName(
  smartName:    string,
  selector:     string,
  eventType:    string,
  stepNum:      number,
): string {
  const verb = eventTypeToVerb(eventType);  // e.g. "Click", "Choose File", "Set Date"

  // Clean and validate smartName
  const clean = (smartName || '').trim().replace(/\s+/g, ' ');
  const isJunk = !clean
    || clean.length <= 1
    || JUNK_NAMES.has(clean.toLowerCase())
    || /^\d+$/.test(clean);   // purely numeric

  if (!isJunk && clean.length <= 80) {
    // Prefix with verb for clarity: "Click Mediation Configuration", "Choose File Upload Area"
    return `${verb} ${clean}`.substring(0, 80);
  }

  // Derive a meaningful label from the selector — extract the human-readable part
  // 1. Stable ID: #submitBtn or @id="submitBtn" → "Submit Btn"
  const idMatch = selector.match(/(?:^#|@id=["'])([a-zA-Z][\w-]{1,40})/);
  if (idMatch) {
    return `${verb} ${idMatch[1].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`;
  }
  // 2. for attribute on label: label[for="FlgEnable"] → "Flg Enable"
  const forMatch = selector.match(/\[for="([^"]{1,60})"\]/);
  if (forMatch) {
    return `${verb} ${forMatch[1].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`;
  }
  // 3. aria-label, placeholder, name, title attributes
  const attrMatch = selector.match(/\[(?:aria-label|placeholder|name|title)="([^"]{2,60})"\]/);
  if (attrMatch) {
    return `${verb} ${attrMatch[1].replace(/\b\w/g, c => c.toUpperCase())}`.substring(0, 80);
  }
  // 4. XPath text: //span[normalize-space(.)="Some Text"]
  const xpathText = selector.match(/normalize-space\(\.\)="([^"]{2,60})"/);
  if (xpathText) {
    return `${verb} ${xpathText[1]}`.substring(0, 80);
  }
  // 5. data-testid / data-qa / data-cy
  const testid = selector.match(/data-(?:testid|qa|cy)="([^"]+)"/);
  if (testid) {
    return `${verb} ${testid[1].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`.substring(0, 80);
  }
  // 6. aria-controls / aria-owns (custom widget anchors)
  const ariaControls = selector.match(/aria-controls="([^"]{2,50})"/);
  if (ariaControls) {
    return `${verb} ${ariaControls[1].replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`;
  }
  // 7. href-based: a[href="/patients"] → "Patients Link"
  const hrefMatch = selector.match(/a\[href="([^"]{1,60})"\]/);
  if (hrefMatch) {
    const hrefLabel = hrefMatch[1].replace(/^\/+/, '').replace(/[-_/]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    if (hrefLabel) return `${verb} ${hrefLabel} Link`.substring(0, 80);
  }
  // 8. Generic type attribute: input[type="submit"] → "Submit Input"
  const typeMatch = selector.match(/\[type="([^"]{2,30})"\]/);
  if (typeMatch) {
    return `${verb} ${typeMatch[1].replace(/\b\w/g, c => c.toUpperCase())}`;
  }

  // Numbered fallback — still prefixed with natural verb
  return `${verb} Element ${stepNum}`;
}

/**
 * Auto-create a new draft Locator Repository entry for an unmatched selector.
 * Marked as draft=true — will be deduped and finalised at Save Script time.
 * Returns the newly created Locator.
 */
function createLocator(
  projectId:      string,
  selector:       string,
  selectorType:   string,
  smartName:      string,
  eventType:      string,
  stepNum:        number,
  createdBy:      string,
  healingProfile?: HealingProfile,
  alternatives?:   LocatorAlternative[],
  importanceScore?: number,
  pageKey?:        string,
  widgetRule?:     string | null,
  frameworkHints?: FrameworkHints | null,
  iframeSelector?: string | null,
  signals?:        SignalMap             | null,
  signalSchemaVersion?: number          | null,
  signalCollection?:   SignalCollectionMeta | null,
  widgetEvidenceArg?:  WidgetEvidence | null,
  widgetModelArg?:     WidgetModel    | null,
): { loc: Locator; created: boolean } {
  const name = buildLocatorName(smartName, selector, eventType, stepNum);

  const loc: Locator = {
    id:             uuidv4(),
    name,
    selector,
    selectorType:   mapSelectorType(selectorType),
    pageModule:     '',
    projectId,
    description:    'Auto-captured by recorder',
    draft:          true,   // finalised (deduped) when script is saved
    createdBy,
    createdAt:      new Date().toISOString(),
    updatedAt:      new Date().toISOString(),
    // Self-healing fields
    importanceScore: importanceScore ?? undefined,
    alternatives:    alternatives?.length ? alternatives : undefined,
    healingProfile:  healingProfile ?? undefined,
    healingStats: {
      healCount:      0,
      lastHealedAt:   null,
      lastHealedFrom: null,
      lastHealedBy:   null,
    },
    pageKey:        pageKey        ?? null,
    iframeSelector: iframeSelector ?? null,
    nameSource: 'auto',   // recorder-generated — user rename via UI flips this to 'user'
    // Phase 2: Widget Pattern Engine metadata
    widgetRule:     widgetRule     ?? undefined,
    frameworkHints: frameworkHints ?? undefined,
    // Phase 2: Signal Persistence — transport only, not read until Phase 3
    signals:             signals             ?? undefined,
    signalSchemaVersion: signalSchemaVersion ?? undefined,
    signalCollection:    signalCollection    ?? undefined,
    // Phase 2B: Widget Intelligence — persisted only when CLASSIFIED
    widgetEvidence:     widgetEvidenceArg ?? undefined,
    widgetModel:        widgetModelArg    ?? undefined,
    widgetModelVersion: widgetModelArg?.modelVersion ?? undefined,
  };
  upsert(LOCATORS, loc);
  return { loc, created: true };
}

function mapSelectorType(raw: string): Locator['selectorType'] {
  const map: Record<string, Locator['selectorType']> = {
    css:         'css',
    xpath:       'xpath',
    id:          'id',
    name:        'name',
    text:        'text',
    testid:      'testid',
    role:        'role',
    label:       'label',
    placeholder: 'placeholder',
    nth:         'nth',
    last:        'last',
    'shadow-css': 'shadow-css',
  };
  return map[raw] ?? 'css';
}

/**
 * Recorder v2 emits composite selector strings for Playwright-native locators:
 *   role:button:Upload Files   → locatorType='role',    locator='button:Upload Files'
 *   label:Username             → locatorType='label',   locator='Username'
 *   placeholder:Enter name     → locatorType='placeholder', locator='Enter name'
 *
 * This function decodes those and returns { selector, selectorType } ready for storage.
 */
function decodeSelector(raw: string, rawType: string): { selector: string; selectorType: string } {
  if (rawType === 'role' || raw.startsWith('role:')) {
    const parts = raw.replace(/^role:/, '').split(':');
    // parts[0] = role (button/link/…), parts[1..] = accessible name
    const name = parts.slice(1).join(':');
    return { selector: `${parts[0]}:${name}`, selectorType: 'role' };
  }
  if (rawType === 'label' || raw.startsWith('label:')) {
    return { selector: raw.replace(/^label:/, ''), selectorType: 'label' };
  }
  if (rawType === 'placeholder' || raw.startsWith('placeholder:')) {
    return { selector: raw.replace(/^placeholder:/, ''), selectorType: 'placeholder' };
  }
  return { selector: raw, selectorType: rawType };
}

// ── Main parser ───────────────────────────────────────────────────────────────
export interface ParseResult {
  step:            ScriptStep;
  locatorCreated:  boolean;    // true if a new repo entry was auto-created
  locatorName:     string;     // name of the resolved / created locator
}

export function parseRecorderEvent(
  event:     RecorderEvent,
  projectId: string,
  createdBy: string,
  order:     number,           // 1-based step position in the script
): ParseResult {
  const keyword = EVENT_TO_KEYWORD[event.eventType] ?? event.eventType;

  // Keywords that don't target a DOM element — no locator needed
  const noLocatorKeywords = new Set([
    'GOTO', 'ACCEPT ALERT', 'ACCEPT DIALOG', 'HANDLE PROMPT',
    'ASSERT URL', 'ASSERT TOAST', 'WAIT FOR TOAST',
    'PRESS KEY',    // chord string, not a DOM element
    'SCROLL TO',    // positional scroll — value carries {x,y}; locator is optional
    'SWITCH FRAME', // frame selector stored in value, not locator repo
    'SWITCH MAIN',  // no locator — returns to top-level document
    'RF PAN',       // viewport pan — no element locator
    'RF DROP NODE', // drop target is the canvas pane, not a stable element locator
    // RF NODE DRAG: selector is nodeStableSel (data-testid/aria-label/text) — saved to locator repo
    // RF CONNECT:   selector is sourceNodeStableSel — saved to locator repo for self-healing
    // CANVAS DRAG, RF NODE DRAG, RF CONNECT intentionally NOT here — node locator IS saved to repo.
    // ASSERT TEXT and ASSERT VISIBLE DO have a locator target
  ]);

  let locatorId:   string | null = null;
  let locatorName: string        = '';
  let locatorCreated             = false;

  // Decode composite selector strings emitted by recorder v2
  // e.g. "role:button:Upload Files" → { selector: "button:Upload Files", selectorType: "role" }
  const decoded = decodeSelector(event.selector || '', event.selectorType || 'css');
  let locator:     string | null = decoded.selector || null;
  let locatorType: string        = decoded.selectorType;

  // Phase 2B: Widget Intelligence — build evidence and classify before locator paths branch.
  // Pure function: no side effects. Parser remains unaware of widget semantics.
  const widgetEvidence = buildWidgetEvidence(event);
  const widgetResult   = analyzeWidget(widgetEvidence);
  const widgetModel: WidgetModel | undefined =
    widgetResult.status === 'CLASSIFIED' ? widgetResult.winner! : undefined;

  if (!noLocatorKeywords.has(keyword) && decoded.selector) {
    // Step 1: match by exact decoded selector
    const existing = findLocatorBySelector(projectId, decoded.selector);
    if (existing) {
      locatorId   = existing.id;
      locatorName = existing.name;
      locator     = existing.selector;
      locatorType = existing.selectorType;
      // Refresh healing data from recorder v4+ if not yet captured.
      // Also refresh signal data from Phase 1+ if not yet stored.
      const needsHealingRefresh  = event.healingProfile && !existing.healingProfile;
      const needsSignalRefresh   = event.signals && !existing.signals;
      const needsWidgetRefresh   = widgetModel && !existing.widgetModel;
      // FRAME REFRESH: the three conditions above are all "first encounter" checks — they
      // only fire when a field is MISSING. A locator recorded again from a different frame
      // path therefore kept its old iframeSelector forever: line ~437 would have written the
      // new value correctly, but the upsert never ran. That is how 'Click Glaf' stayed on a
      // bare '#pact3' after SH-20 re-recorded it as '#pact1 >> #pact3'.
      // It matters beyond codegen (which now prefers the script's SWITCH FRAME steps):
      // healing.routes.ts reads locEntry.iframeSelector to scope its candidate search, so a
      // stale frame sends the healer hunting in a frame that cannot be resolved, and the
      // failure reads as "could not heal" rather than "looked in the wrong place".
      const needsFrameRefresh = !!event.iframeSelector
        && event.iframeSelector !== (existing as any).iframeSelector;
      if (needsHealingRefresh || needsSignalRefresh || needsWidgetRefresh || needsFrameRefresh) {
        // Keep healingProfile.iframeSelector in step with the record's. Previously hp was
        // built only when the event carried a healingProfile, so a frame-only refresh left
        // the profile's copy stale — and healing reads that copy as a fallback.
        const baseProfile = event.healingProfile ?? existing.healingProfile;
        const hp = event.iframeSelector && baseProfile
          ? { ...baseProfile, iframeSelector: event.iframeSelector }
          : event.healingProfile;
        upsert(LOCATORS, {
          ...existing,
          healingProfile:  hp                  ?? existing.healingProfile,
          alternatives:    event.alternatives?.length ? event.alternatives : existing.alternatives,
          importanceScore: event.importanceScore ?? existing.importanceScore,
          pageKey:         event.pageKey         ?? existing.pageKey         ?? null,
          iframeSelector:  event.iframeSelector  ?? existing.iframeSelector  ?? null,
          healingStats:    existing.healingStats ?? { healCount: 0, lastHealedAt: null, lastHealedFrom: null, lastHealedBy: null },
          widgetRule:      event.widgetRule      ?? existing.widgetRule      ?? null,
          frameworkHints:  event.frameworkHints  ?? existing.frameworkHints  ?? null,
          // Phase 2: persist signals on first encounter — never overwrite with undefined
          signals:             event.signals             ?? existing.signals             ?? null,
          signalSchemaVersion: event.signalSchemaVersion ?? existing.signalSchemaVersion ?? null,
          signalCollection:    event.signalCollection    ?? existing.signalCollection    ?? null,
          // Phase 2B: Widget Intelligence — persist on first CLASSIFIED result only
          widgetEvidence:      widgetEvidence ?? existing.widgetEvidence ?? null,
          widgetModel:         widgetModel    ?? existing.widgetModel    ?? null,
          widgetModelVersion:  widgetModel?.modelVersion ?? existing.widgetModelVersion ?? null,
          updatedAt:       new Date().toISOString(),
        });
      }
    } else {
      // Step 2: auto-create with decoded selector + type (including healing data from recorder v4+)
      const newHealingProfile = event.iframeSelector && event.healingProfile
        ? { ...event.healingProfile, iframeSelector: event.iframeSelector }
        : event.healingProfile;
      const { loc: newLoc, created } = createLocator(
        projectId,
        decoded.selector,
        decoded.selectorType,
        event.smartName,
        event.eventType,
        event.stepNum,
        createdBy,
        newHealingProfile,
        event.alternatives,
        event.importanceScore,
        event.pageKey,
        event.widgetRule,
        event.frameworkHints,
        event.iframeSelector,
        event.signals,
        event.signalSchemaVersion,
        event.signalCollection,
        widgetEvidence,
        widgetModel,
      );
      locatorId      = newLoc.id;
      locatorName    = newLoc.name;
      locator        = newLoc.selector;
      locatorType    = newLoc.selectorType;
      locatorCreated = created;
    }
  }

  const step: ScriptStep = {
    id:          uuidv4(),
    order,
    keyword,
    locator,
    locatorId,
    locatorType,
    locatorName:  locatorName || undefined as any,  // convenience — not in type but used by UI
    valueMode:    'static',
    value:        event.value ?? null,
    testData:     [],
    description:  buildDescription(event),
    screenshot:   false,
    // ── v5 extra metadata (stored on step for codegen + UI display) ──────────
    ...(event.frameContext   ? { frameContext:    event.frameContext   } : {}),
    ...(event.iframeSelector ? { iframeSelector: event.iframeSelector } : {}),
    ...(event.position      ? { position:       event.position      } : {}),
    ...(event.scrollPosition? { scrollPosition: event.scrollPosition} : {}),
    ...(event.toSelector    ? { toSelector:     event.toSelector,
                                toSelectorType: event.toSelectorType } : {}),
    ...(event.canvasDrag    ? { canvasDrag:     event.canvasDrag    } : {}),
    ...(event.rfAction      ? { rfAction:       event.rfAction      } : {}),
  } as ScriptStep & { locatorName?: string };

  return { step, locatorCreated, locatorName };
}

// ── Description builder ───────────────────────────────────────────────────────
function buildDescription(event: RecorderEvent): string {
  const name  = event.smartName || event.selector || '';
  const val   = event.value || '';
  const verb  = eventTypeToVerb(event.eventType);   // always natural language
  switch (event.eventType) {
    case 'CLICK':          return name ? `Click ${name}` : 'Click element';
    case 'FILL':           return name ? `Fill "${val}" in ${name}` : `Fill "${val}"`;
    case 'SELECT':         return name ? `Select "${val}" in ${name}` : `Select "${val}"`;
    case 'CHECK':          return name ? `Check ${name}` : 'Check element';
    case 'UNCHECK':        return name ? `Uncheck ${name}` : 'Uncheck element';
    case 'UPLOAD':         return val  ? `Upload file: ${val}` : 'Upload file';
    case 'FILE_CHOOSER':   return name ? `Choose file for ${name}` : 'Choose file';
    case 'DATE_PICKER':    return name ? `Set date "${val}" on ${name}` : `Set date "${val}"`;
    case 'ASSERT_VISIBLE': return val  ? `Assert visible: ${val}` : 'Assert element visible';
    case 'ASSERT_TOAST':   return val  ? `Assert toast: "${val}"` : 'Assert toast appeared';
    case 'ASSERT_TEXT':    return val  ? `Assert text: "${val}"` : 'Assert element text';
    case 'ASSERT_URL':     return val  ? `Assert URL contains: ${val}` : 'Assert page URL';
    case 'GOTO':           return val  ? `Navigate to ${val}` : 'Navigate to page';
    case 'ACCEPT_ALERT':   return val  ? `Accept alert: ${val}` : 'Accept alert';
    case 'ACCEPT_DIALOG':  return val  ? `Accept dialog: ${val}` : 'Accept dialog';
    case 'DISMISS_DIALOG': return val  ? `Dismiss dialog: ${val}` : 'Dismiss dialog';
    case 'HANDLE_PROMPT':  return val  ? `Handle prompt: ${val}` : 'Handle prompt';
    case 'HOVER':          return name ? `Hover over ${name}` : 'Hover over element';
    case 'FOCUS':          return name ? `Focus on ${name}` : 'Focus on element';
    case 'DBLCLICK':        return name ? `Double-click ${name}` : 'Double-click element';
    case 'RIGHT_CLICK':     return name ? `Right-click ${name}` : 'Right-click element';
    case 'PRESS_KEY':       return val  ? `Press key: ${val}` : 'Press key';
    case 'DRAG':            return name ? `Drag ${name}` : 'Drag element';
    case 'SCROLL':          return val  ? `Scroll to ${val}` : 'Scroll page';
    case 'CLICK_AT_COORDS': return val  ? `Click canvas at ${val}` : 'Click at coordinates';
    case 'SWITCH_FRAME':    return val  ? `Switch to frame: ${val}` : 'Switch frame';
    case 'SWITCH_MAIN':     return 'Switch to main frame';
    case 'CANVAS_DRAG': {
      try {
        const cd = JSON.parse(val || '{}');
        return `Canvas drag (${cd.fromX ?? '?'},${cd.fromY ?? '?'}) → (${cd.toX ?? '?'},${cd.toY ?? '?'})`;
      } catch { return 'Canvas drag'; }
    }
    case 'RF_NODE_DRAG': {
      try {
        const d = JSON.parse(val || '{}');
        const lbl = d.nodeLabel || d.nodeId || '?';
        return `Move node "${lbl}" by (${d.deltaFlow?.x ?? '?'}, ${d.deltaFlow?.y ?? '?'})`;
      } catch { return 'RF node drag'; }
    }
    case 'RF_CONNECT': {
      try {
        const d = JSON.parse(val || '{}');
        const src = d.sourceNodeLabel || d.sourceNode || '?';
        const tgt = d.targetNodeLabel || d.targetNode || '?';
        return `Connect "${src}" → "${tgt}"`;
      } catch { return name ? `Connect "${name}"` : 'Connect nodes'; }
    }
    case 'RF_PAN': {
      try {
        const d = JSON.parse(val || '{}');
        return `Pan canvas (${d.dx ?? '?'}, ${d.dy ?? '?'})`;
      } catch { return 'Pan canvas'; }
    }
    case 'RF_DROP_NODE': {
      try {
        const d = JSON.parse(val || '{}');
        const lbl = d.placedNodeLabel || d.nodeType || '?';
        return `Drop node "${lbl}" at flow (${d.dropFlow?.x ?? '?'}, ${d.dropFlow?.y ?? '?'})`;
      } catch { return 'Drop node'; }
    }
    default:                return name ? `${verb} ${name}` : verb;
  }
}

// ── Post-recording step normalizer ────────────────────────────────────────────
//
// Runs once when the user clicks Stop Recording (called in recorder.routes.ts
// before the steps array is returned to the UI).  Never mutates steps in-place
// during live capture — only applied to the completed snapshot.
//
// Rules applied in order:
//  N1. Drop blank steps (empty keyword AND empty locator AND empty value)
//  N2. Drop SCROLL steps where position is {x:0,y:0} (initial-position noise)
//  N3. Collapse consecutive SCROLL steps on the same target — keep last only
//  N4. Merge consecutive FILL steps on the same locator — keep last value only
//  N5. Drop CLICK that immediately precedes a FILL/SELECT on the same locator
//  N6. Drop CLICK that immediately follows a SELECT on the same locator (browser synthetic)
//  N7. Deduplicate consecutive identical steps (same keyword + locator + value)
//  N8. Collapse burst of consecutive ASSERT_TEXT / ASSERT_TOAST / ASSERT_VISIBLE
//      with identical text → keep first occurrence only
//  N9. Re-number order field 1-based after cleanup

export function normalizeRecordedSteps(steps: ScriptStep[]): ScriptStep[] {
  if (!steps || steps.length === 0) return steps;

  let out = [...steps];

  // N1 — blank steps
  out = out.filter(s => {
    const kw  = (s.keyword  ?? '').trim();
    const loc = (s.locator  ?? '').trim();
    const val = (s.value    ?? '').toString().trim();
    return kw !== '' || loc !== '' || val !== '';
  });

  // N2 — scroll to {x:0,y:0} OR {} (initial-position noise emitted before real scroll)
  out = out.filter(s => {
    if (s.keyword !== 'SCROLL TO') return true;
    const raw = (s.value ?? '').toString().trim();
    if (raw === '{}' || raw === '') return false;  // empty object = zero position
    try {
      const pos = JSON.parse(raw);
      if ((pos.x ?? 0) === 0 && (pos.y ?? 0) === 0) return false;
    } catch { /* not JSON — keep */ }
    return true;
  });

  // N2a — drop CLICK steps on PrimeNG dynamic session-scoped panel/content/calendar IDs.
  // pn_id_\d+_panel   = calendar popup opening (not a user intent step)
  // pn_id_\d+_content = calendar day grid navigation divs
  // ny\d+             = Angular/PrimeNG session-scoped IDs (e.g. ny3)
  // These IDs change every page load; the real interaction (FILL DOB, COMBOBOX SELECT) is
  // captured separately by other rules.
  const PN_DYNAMIC_LOC_RE = /pn_id_\d+_(panel|content)|\/\*\[@id="ny\d+"\]/i;
  out = out.filter(s => {
    if ((s.keyword ?? '').toUpperCase().trim() !== 'CLICK') return true;
    return !PN_DYNAMIC_LOC_RE.test(s.locator ?? '');
  });

  // N2b — drop FILL steps where value is a p-calendar input mask placeholder ("__/__/____").
  // This fires when Angular initialises the masked input on focus before the user types.
  // The real value is captured in a subsequent FILL step.
  out = out.filter(s => {
    if ((s.keyword ?? '').toUpperCase().trim() !== 'FILL') return true;
    const v = (s.value ?? '').toString().trim();
    return !/^[_\/\s]+$/.test(v);  // keep steps where value has at least one real char
  });

  // N2c — drop ASSERT_TOAST/ASSERT_TEXT steps whose locator targets PrimeNG sidebar nav
  // tooltip overlays (pn_id_\d+_tooltip). These fire when the nav menu renders on page load
  // and are not real toast assertions — they're sidebar item labels rendered into PrimeNG panels.
  const PN_TOOLTIP_LOC_RE = /pn_id_\d+_tooltip/i;
  out = out.filter(s => {
    const k = (s.keyword ?? '').toUpperCase().trim();
    if (k !== 'ASSERT TOAST' && k !== 'ASSERT TEXT') return true;
    return !PN_TOOLTIP_LOC_RE.test(s.locator ?? '');
  });

  // Helper: case-insensitive keyword comparison (stored data is UPPERCASE)
  const kw = (s: ScriptStep) => (s.keyword ?? '').toUpperCase().trim();

  // N-EDIT — drop pure editing/navigation keystrokes (Backspace, Delete, arrows, Home, End).
  // These are typing-correction noise: the final FILL value already reflects the result, so a
  // standalone edit key is never a meaningful test step. Meaningful keys (Enter, Tab, Escape,
  // F-keys, Ctrl/Meta chords) are preserved. Added for the SH-11 recorder-noise RCA (2026-07).
  const EDIT_KEYS = new Set(['BACKSPACE', 'DELETE', 'ARROWLEFT', 'ARROWRIGHT', 'ARROWUP', 'ARROWDOWN', 'HOME', 'END']);
  out = out.filter(s => {
    if (kw(s) !== 'PRESS KEY') return true;
    return !EDIT_KEYS.has(String(s.value ?? '').trim().toUpperCase());
  });

  // N3 — consecutive SCROLLs on same target → keep last
  out = collapseConsecutive(out, (s) => kw(s) === 'SCROLL TO', (a, b) => locKey(a) === locKey(b));

  // N4 — consecutive FILLs on same locator → keep last (final typed value)
  out = collapseConsecutive(out, (s) => kw(s) === 'FILL', (a, b) => locKey(a) === locKey(b));

  // N5 — CLICK that precedes a FILL/SELECT on the same locator → drop the CLICK
  //       Forward-look window of 3 steps: skips intervening CLICKs on other locators
  //       (e.g. CLICK Username → CLICK Password → FILL Username removes Username click)
  out = forwardLookFilter(out, (arr, i) => {
    if (kw(arr[i]) !== 'CLICK') return true;
    const lk = locKey(arr[i]);
    for (let j = i + 1; j < arr.length && j <= i + 3; j++) {
      const nx = arr[j];
      if ((kw(nx) === 'FILL' || kw(nx) === 'SELECT') && locKey(nx) === lk) return false;
      // Only stop scanning on steps that are clearly a different interaction boundary
      // (navigations, assertions, frame switches) — keep scanning through CLICKs and FILLs.
      // HOVER included: an incidental hover (aggressive G4 capture) must NOT wedge apart a
      // CLICK and its FILL, or the redundant focus-click survives (SH-11 recorder-noise RCA).
      const nxk = kw(nx);
      if (nxk !== 'CLICK' && nxk !== 'FILL' && nxk !== 'SELECT' && nxk !== 'PRESS KEY' && nxk !== 'HOVER') break;
    }
    return true;
  });

  // N5b — empty-value CLICK cluster before SELECT on same locator
  //        Pattern: CLICK combobox → CLICK Month → SELECT combobox → SELECT Month
  out = forwardLookFilter(out, (arr, i) => {
    if (kw(arr[i]) !== 'CLICK' || (arr[i].value ?? '') !== '') return true;
    const lk = locKey(arr[i]);
    for (let j = i + 1; j < arr.length && j <= i + 3; j++) {
      if (kw(arr[j]) === 'SELECT' && locKey(arr[j]) === lk) return false;
    }
    return true;
  });

  // N17 — CLICK cluster before RICH TEXT on same locator → drop all CLICKs
  // Why after N5/N5b: N5 only targets CLICK→FILL/SELECT; RICH TEXT is neither.
  // Why before N9: N9 (dual-locator collapse) must see the already-cleaned array so it
  //   doesn't treat a dropped-CLICK locator as a valid dual-emit pair.
  const richTextLocators = new Set(
    out.filter(s => kw(s) === 'RICH TEXT').map(s => locKey(s))
  );
  if (richTextLocators.size > 0) {
    out = out.filter((step, i, arr) => {
      if (kw(step) !== 'CLICK') return true;
      const lk = locKey(step);
      if (!richTextLocators.has(lk)) return true;
      // Drop this CLICK only if a RICH TEXT on the same locator appears anywhere after position i
      return !arr.slice(i + 1).some(s =>
        kw(s) === 'RICH TEXT' && locKey(s) === lk
      );
    });
  }

  // N6 — CLICK immediately after SELECT on same locator → drop the CLICK
  out = filterWithContext(out, (prev, cur) => {
    if (!prev) return true;
    if (kw(cur) === 'CLICK' && kw(prev) === 'SELECT' && locKey(prev) === locKey(cur)) return false;
    return true;
  });

  // N7 — consecutive exact duplicates (same keyword + locator + value) → keep first
  out = collapseConsecutive(out, () => true, (a, b) => kw(a) === kw(b) && locKey(a) === locKey(b) && String(a.value ?? '') === String(b.value ?? ''));

  // N8 — burst of consecutive ASSERTs with same text → keep first
  const ASSERT_KWS = new Set(['ASSERT TEXT', 'ASSERT TOAST', 'ASSERT VISIBLE']);
  out = collapseConsecutive(
    out,
    (s) => ASSERT_KWS.has(kw(s)),
    (a, b) => kw(a) === kw(b) && String(a.value ?? '') === String(b.value ?? ''),
  );

  // N9 — dual-locator collapse: consecutive same-keyword + same-value on DIFFERENT locators
  out = dualLocatorCollapse(out);

  // N10 — drop ASSERT TOAST/TEXT matching pagination pattern ("Showing X to Y of Z entries")
  const PAGINATION_RE = /^showing\s+\d+\s+to\s+\d+\s+of\s+\d+/i;
  out = out.filter(s => {
    if (kw(s) !== 'ASSERT TOAST' && kw(s) !== 'ASSERT TEXT') return true;
    return !PAGINATION_RE.test((s.value ?? '').toString().trim());
  });

  // N11 — dual-locator collapse for ASSERT steps (strips "Error " prefix injected by alert: locator)
  out = dualLocatorCollapse(out, (s) => ASSERT_KWS.has(kw(s)));

  // N12 — incidental HOVER before a CLICK/FILL/SELECT on the SAME locator → drop the HOVER
  // (keep the action). Forward-look window of 3 steps: the interaction on the same element may
  // be a couple of steps later (e.g. you hover a field, fill a DIFFERENT field, then come back).
  // A hover that reveals a DIFFERENT element you then interact with (menu trigger → menu item)
  // has a different locator, so it is preserved. Widened from immediate-next for SH-11 RCA.
  out = forwardLookFilter(out, (arr, i) => {
    if (kw(arr[i]) !== 'HOVER') return true;
    const lk = locKey(arr[i]);
    for (let j = i + 1; j < arr.length && j <= i + 3; j++) {
      const nk = kw(arr[j]);
      if ((nk === 'CLICK' || nk === 'FILL' || nk === 'SELECT') && locKey(arr[j]) === lk) return false;
      // Stop at a hard interaction boundary (navigation/assert/frame switch); scan through
      // CLICK/FILL/SELECT/PRESS KEY/HOVER which are part of the same form-fill burst.
      if (nk !== 'CLICK' && nk !== 'FILL' && nk !== 'SELECT' && nk !== 'PRESS KEY' && nk !== 'HOVER') break;
    }
    return true;
  });

  // N14 — immediately-repeated sub-sequence collapse (double-submit / recorder noise)
  //
  // Detects when a block of 2–5 steps is recorded twice in a row with identical
  // keyword + locatorId + value fingerprints on every step.
  //
  // Barriers (ALL must pass for collapse to fire):
  //   B1. Repetition must be immediately adjacent — zero steps between block 1 and block 2
  //   B2. No NAVIGATE / GOTO step inside the sub-sequence — navigation = intentional boundary
  //   B3. No ASSERT step inside the sub-sequence — assertion = deliberate checkpoint
  //   B4. All value fields must match exactly (null === null) — different values = retry, not noise
  //
  // Runs AFTER N9/N11 so canonical locators are resolved before fingerprinting.
  // Runs BEFORE N13 so re-numbering happens on the cleaned array.
  out = collapseRepeatedSubsequence(out);

  // N15 — CLICK combobox:<name> immediately followed by CLICK option:<value> → COMBOBOX SELECT
  // Collapses the two-step PrimeNG / custom dropdown interaction into a single atomic step.
  // The trigger step becomes COMBOBOX SELECT with the option text as the value.
  // Only fires when the trigger locator starts with "combobox:" (role locator emitted by the
  // recorder's bestSelector step 8) and the option locator starts with "option:" (same source).
  // Old recordings with xpath option locators are NOT collapsed here — they need manual update.
  out = collapseComboboxSelect(out);

  // N16 — consecutive CLICK steps on the same physical element captured twice with different
  // XPath forms for the same aria-label (e.g. //*[@aria-label="Mumbai"] vs //li[@aria-label="Mumbai"]).
  // The recorder's N9 dualLocatorCollapse preserves both because they have distinct locatorIds.
  // N16 extracts the aria-label value from both XPaths; if they match, keeps the more specific
  // (tag-qualified) form and drops the wildcard //* version.
  out = collapseAriaLabelDuplicates(out);

  // NF1 — Fix SWITCH_FRAME/SWITCH_MAIN ordering: when an action step lands immediately before
  // a SWITCH_FRAME (race condition in Chrome extension async sendMessage), swap them so the
  // frame switch precedes the action that needs it.
  out = fixFrameSwitchOrder(out);

  // NF1b — Rebuild frame switches from each step's own iframeSelector.
  // The recorder cannot get this right on its own: _lastPostedFrameKey lives in each
  // content_script INSTANCE, so on pact1 -> pact3 -> pact1 the pact1 instance still
  // held '#pact1' and emitted nothing on the way back, leaving every later step
  // inheriting the pact3 context. Only the server sees the whole ordered stream.
  // Runs before NF2/NF4 so those still tidy up anything this pass leaves.
  out = rebuildFrameSwitches(out);

  // NF2 — Remove consecutive duplicate SWITCH_FRAME steps for the same frame.
  out = deduplicateFrameSwitches(out);

  // NF3 — Drop steps with blank/null keyword (orphan steps from recorder race conditions).
  out = out.filter(s => !!(s.keyword ?? '').trim());

  // NF4 — Drop redundant SWITCH FRAME steps when already inside that frame (no SWITCH MAIN in between).
  out = dropRedundantFrameSwitches(out);

  // NF5 — Drop consecutive duplicate action steps (same keyword + locator + value) — race condition artifact.
  out = deduplicateConsecutiveSteps(out);

  // N13 — re-number
  out = out.map((s, i) => ({ ...s, order: i + 1 }));

  return out;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// NF1b: derive SWITCH FRAME / SWITCH MAIN purely from each step's iframeSelector,
// which the recorder stamps with the ABSOLUTE frame chain ('#outer >> #inner').
// Recorder-emitted switches are discarded and replaced, because a single frame's
// content_script can only see its own boundary crossings, never the global order.
//
// No-op when NO step carries an iframeSelector — older recordings and steps that
// have been round-tripped through the Script Editor (which rebuilds steps from DOM
// rows and drops fields it has no column for) keep their existing switch steps.
export function rebuildFrameSwitches(steps: ScriptStep[]): ScriptStep[] {
  const chainOf = (s: ScriptStep): string | null => {
    const v = (s as any).iframeSelector;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  if (!steps.some(chainOf)) return steps;

  const isSwitch = (s: ScriptStep) => {
    const kw = (s.keyword ?? '').toUpperCase().trim();
    return kw === 'SWITCH FRAME' || kw === 'SWITCH MAIN';
  };

  const mkSwitch = (chain: string | null): ScriptStep => {
    const leaf = chain ? (chain.split('>>').pop() ?? chain).trim() : '';
    const name = leaf.replace(/^#/, '');
    return {
      id:           uuidv4(),
      order:        0,                       // renumbered by N13
      keyword:      chain ? 'SWITCH FRAME' : 'SWITCH MAIN',
      locatorName:  null,
      locatorType:  chain ? 'css' : null,
      locator:      chain ?? null,
      locatorId:    null,
      valueMode:    'static',
      value:        chain ? name : null,
      testData:     [],
      fnStepValues: [],
      description:  chain ? `Switch to frame: ${name}` : 'Switch to main frame',
      screenshot:   false,
    } as ScriptStep;
  };

  const out: ScriptStep[] = [];
  let active: string | null = null;
  for (const s of steps) {
    if (isSwitch(s)) continue;               // recorder's own switches are unreliable
    const want = chainOf(s);
    if (want !== active) {
      // Only emit SWITCH MAIN when we were actually inside a frame.
      if (want !== null || active !== null) out.push(mkSwitch(want));
      active = want;
    }
    out.push(s);
  }
  return out;
}

// Stable locator identity: prefer locatorId, fall back to locator string lowercased
function locKey(s: ScriptStep): string {
  return (s.locatorId ?? (s.locator ?? '').toLowerCase().trim());
}

// For steps matching predicate, collapse consecutive runs where groupFn says they're equivalent
// — within each run, only the LAST item survives (most-recent state wins).
function collapseConsecutive(
  steps: ScriptStep[],
  predicate: (s: ScriptStep) => boolean,
  groupFn: (a: ScriptStep, b: ScriptStep) => boolean,
): ScriptStep[] {
  const result: ScriptStep[] = [];
  let i = 0;
  while (i < steps.length) {
    if (!predicate(steps[i])) {
      result.push(steps[i++]);
      continue;
    }
    // Collect run of consecutive matching steps that are equivalent
    let runEnd = i;
    while (runEnd + 1 < steps.length && predicate(steps[runEnd + 1]) && groupFn(steps[i], steps[runEnd + 1])) {
      runEnd++;
    }
    // Keep last of run (final value / final scroll position)
    result.push(steps[runEnd]);
    i = runEnd + 1;
  }
  return result;
}

// Filter where each step sees its predecessor (after prior filters have run)
function filterWithContext(
  steps: ScriptStep[],
  keep: (prev: ScriptStep | null, cur: ScriptStep) => boolean,
): ScriptStep[] {
  const result: ScriptStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const prev = result.length > 0 ? result[result.length - 1] : null;
    if (keep(prev, steps[i])) result.push(steps[i]);
  }
  return result;
}

// Forward-look filter: keep(steps, i) receives the FULL original array and current index.
// Allows rules to peek ahead without being blocked by already-removed steps.
function forwardLookFilter(
  steps: ScriptStep[],
  keep: (steps: ScriptStep[], i: number) => boolean,
): ScriptStep[] {
  return steps.filter((_, i) => keep(steps, i));
}

// N9 helper: collapse consecutive same-keyword + same-value pairs that differ only in locator.
// Recorder emits both the XPath path and the label/role locator for the same element.
// Keep whichever has the better locator (non-XPath wins); drop the other.
// predicate: optional filter — only collapse steps matching this predicate (default: all steps)
function dualLocatorCollapse(steps: ScriptStep[], predicate?: (s: ScriptStep) => boolean): ScriptStep[] {
  function isXPath(s: ScriptStep): boolean {
    return s.locatorType === 'xpath' || (s.locator ?? '').startsWith('//*') || (s.locator ?? '').startsWith('(//');
  }
  // For asserts, also normalise value for comparison — strip leading "Error " prefix that
  // the alert: composite locator injects (e.g. "Error Internal server error..." vs "Internal server error...")
  function normVal(s: ScriptStep): string {
    return String(s.value ?? '').replace(/^Error\s+/i, '').trim();
  }
  const result: ScriptStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    const cur  = steps[i];
    const prev = result.length > 0 ? result[result.length - 1] : null;
    const applies = !predicate || predicate(cur);
    // Dual-emit guard for empty-value CLICKs only:
    // The recorder emits two locators for one physical click (XPath + friendly CSS).
    // But consecutive CLICKs with empty value can also be two DIFFERENT navigation clicks.
    // Rule: if BOTH steps have distinct non-null locatorIds AND the value is empty (CLICK),
    // treat them as different elements and do NOT collapse.
    // For FILL / SELECT / HOVER (value present or locator-typed), same-element dual-emit
    // is always safe to collapse by the XPath-vs-label heuristic regardless of locatorId.
    const curVal  = normVal(cur);
    const prevVal = prev != null ? normVal(prev) : '';
    const bothEmptyValue = curVal === '' && prevVal === '';
    const bothHaveDistinctLocatorIds =
      bothEmptyValue &&
      cur.locatorId != null && prev != null && prev.locatorId != null &&
      cur.locatorId !== prev.locatorId;
    // FRAME GUARD: a dual-emit is one physical action on ONE element, so both halves
    // always come from the SAME frame. Two steps whose frame chains differ are two
    // different elements by definition and must never collapse -- e.g. filling the
    // same value into a field in #pact1 and another in #pact1 >> #pact3, which the
    // value-based heuristic above would otherwise merge into one, silently losing a
    // step. The existing locatorId guard does not cover this: it only applies when
    // BOTH values are empty.
    const frameOf = (s: ScriptStep): string | null => {
      const v = (s as any).iframeSelector;
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    };
    const sameFrame = prev != null && frameOf(prev) === frameOf(cur);
    if (
      applies &&
      prev &&
      sameFrame &&
      (!predicate || predicate(prev)) &&
      !bothHaveDistinctLocatorIds &&
      (prev.keyword ?? '').toUpperCase() === (cur.keyword ?? '').toUpperCase() &&
      normVal(prev) === normVal(cur) &&
      locKey(prev) !== locKey(cur)   // different locators — potential dual-emit
    ) {
      const prevXPath = isXPath(prev);
      const curXPath  = isXPath(cur);
      if (!prevXPath && curXPath) {
        continue;                         // prev already better — drop cur
      }
      if (prevXPath && !curXPath) {
        result[result.length - 1] = cur;  // cur is better — replace prev
        continue;
      }
      continue;                           // both same quality — keep prev, drop cur
    }
    result.push(cur);
  }
  return result;
}

// N14 helper: detect and drop immediately-repeated sub-sequences (double-submit noise).
// Window size: 2–5 steps. Barriers: no NAVIGATE/GOTO, no ASSERT, exact value match, adjacent only.
function collapseRepeatedSubsequence(steps: ScriptStep[]): ScriptStep[] {
  const NAVIGATE_KWS = new Set(['NAVIGATE TO', 'GOTO', 'NAVIGATE']);
  const ASSERT_KWS   = new Set(['ASSERT TEXT', 'ASSERT TOAST', 'ASSERT VISIBLE', 'ASSERT URL', 'ASSERT']);

  function stepFp(s: ScriptStep): string {
    return `${(s.keyword ?? '').toUpperCase()}|${locKey(s)}|${String(s.value ?? '')}`;
  }

  function hasBarrierStep(block: ScriptStep[]): boolean {
    return block.some(s => {
      const k = (s.keyword ?? '').toUpperCase().trim();
      return NAVIGATE_KWS.has(k) || ASSERT_KWS.has(k);
    });
  }

  let out = [...steps];
  let changed = true;
  // Loop until no more collapses — a collapse can reveal a new repeated sub-sequence
  while (changed) {
    changed = false;
    outer: for (let w = 2; w <= 5; w++) {
      for (let i = 0; i <= out.length - w * 2; i++) {
        const blockA = out.slice(i, i + w);
        const blockB = out.slice(i + w, i + w * 2);
        // B2/B3 — barrier steps inside either block
        if (hasBarrierStep(blockA) || hasBarrierStep(blockB)) continue;
        // B4 + B1 — all fingerprints match exactly (ensures adjacency by slice construction)
        const match = blockA.every((s, idx) => stepFp(s) === stepFp(blockB[idx]));
        if (!match) continue;
        // Collapse: keep blockA, drop blockB
        out = [...out.slice(0, i + w), ...out.slice(i + w * 2)];
        changed = true;
        break outer;
      }
    }
  }
  return out;
}

// NF1 — Swap action step + immediately-following SWITCH_FRAME when the SWITCH_FRAME belongs
// before the action (Chrome extension race condition: action HTTP arrived before SWITCH_FRAME)
function fixFrameSwitchOrder(steps: ScriptStep[]): ScriptStep[] {
  const FRAME_KWS = new Set(['SWITCH FRAME', 'SWITCH_FRAME', 'SWITCH MAIN', 'SWITCH_MAIN']);
  const result = [...steps];
  for (let i = 0; i < result.length - 1; i++) {
    const cur  = result[i];
    const next = result[i + 1];
    const curKw  = (cur.keyword ?? '').toUpperCase().trim();
    const nextKw = (next.keyword ?? '').toUpperCase().trim();
    if (!FRAME_KWS.has(curKw) && FRAME_KWS.has(nextKw)) {
      result[i]     = next;
      result[i + 1] = cur;
      i++; // skip the just-placed action step
    }
  }
  return result;
}

// NF2 — Remove consecutive duplicate SWITCH_FRAME steps for the same frame
function deduplicateFrameSwitches(steps: ScriptStep[]): ScriptStep[] {
  const FRAME_KWS = new Set(['SWITCH FRAME', 'SWITCH_FRAME']);
  return steps.filter((step, i) => {
    if (i === 0) return true;
    const kw = (step.keyword ?? '').toUpperCase().trim();
    if (!FRAME_KWS.has(kw)) return true;
    const prev = steps[i - 1];
    const prevKw = (prev.keyword ?? '').toUpperCase().trim();
    return !(FRAME_KWS.has(prevKw) && (prev.locator ?? '') === (step.locator ?? ''));
  });
}

// NF4 — Drop SWITCH FRAME steps that are redundant because we're already inside that frame.
// Tracks current frame state as steps are processed; resets on SWITCH MAIN.
function dropRedundantFrameSwitches(steps: ScriptStep[]): ScriptStep[] {
  const SWITCH_FRAME_KWS = new Set(['SWITCH FRAME', 'SWITCH_FRAME']);
  const SWITCH_MAIN_KWS  = new Set(['SWITCH MAIN', 'SWITCH_MAIN']);
  let currentFrame: string | null = null;
  return steps.filter(step => {
    const kw = (step.keyword ?? '').toUpperCase().trim();
    if (SWITCH_MAIN_KWS.has(kw)) {
      currentFrame = null;
      return true;
    }
    if (SWITCH_FRAME_KWS.has(kw)) {
      const target = (step.locator ?? '').trim();
      if (target === currentFrame) return false; // already in this frame — drop
      currentFrame = target;
      return true;
    }
    return true;
  });
}

// NF5 — Remove consecutive duplicate action steps (same keyword + locator + value).
// Caused by Chrome extension race: the same action gets emitted twice in rapid succession.
function deduplicateConsecutiveSteps(steps: ScriptStep[]): ScriptStep[] {
  return steps.filter((step, i) => {
    if (i === 0) return true;
    const prev = steps[i - 1];
    return !(
      (step.keyword ?? '') === (prev.keyword ?? '') &&
      (step.locator  ?? '') === (prev.locator  ?? '') &&
      (step.value    ?? '') === (prev.value    ?? '')
    );
  });
}

// ── Login boilerplate detector ────────────────────────────────────────────────
//
// Scans the first N steps of a recorded script for the canonical login sequence:
//   FILL Username → FILL Password → CLICK btnLogin   (+ optional nav CLICKs after)
//
// Returns suggestions for wrapping the boilerplate in a CALL FUNCTION.
// N15 helper: collapse CLICK combobox:<name> + CLICK option:<value> → COMBOBOX SELECT.
// Handles two trigger locator formats:
//   combobox:<name>    — trigger had aria-label set (e.g. already-selected value like "Ms.")
//   combobox-ph:<name> — trigger had no aria-label (unselected); name comes from placeholder text
// Old xpath-based option clicks are intentionally left as-is; they need a manual script update.
function collapseComboboxSelect(steps: ScriptStep[]): ScriptStep[] {
  const result: ScriptStep[] = [];
  let i = 0;
  while (i < steps.length) {
    const cur  = steps[i];
    const next = steps[i + 1];
    const curKw  = (cur.keyword  ?? '').toUpperCase().trim();
    const nextKw = (next?.keyword ?? '').toUpperCase().trim();
    const curLoc  = (cur.locator  ?? '').toLowerCase();
    const nextLoc = (next?.locator ?? '').toLowerCase();

    if (
      curKw === 'CLICK' && nextKw === 'CLICK' && next &&
      (curLoc.startsWith('combobox:') || curLoc.startsWith('combobox-ph:')) &&
      (nextLoc.startsWith('option:') || /^\/\/[\w*]+\[@aria-label=/i.test(nextLoc))
    ) {
      // Extract option text: "option:Male" → "Male", or aria-label XPath → strip quotes
      let optionText: string;
      if (nextLoc.startsWith('option:')) {
        optionText = (next.locator ?? '').replace(/^option:/i, '').trim();
      } else {
        const m = (next.locator ?? '').match(/@aria-label=["']([^"']+)["']/);
        optionText = m ? m[1] : (cur.description ?? '').replace(/^click\s*/i, '').trim();
      }
      const triggerLabel = (cur.locator ?? '').replace(/^combobox(?:-ph)?:/i, '').trim();
      result.push({
        ...cur,
        keyword: 'COMBOBOX SELECT',
        value: optionText,
        description: `Select "${optionText}" from ${triggerLabel} combobox`,
      });
      i += 2;
    } else {
      result.push(cur);
      i++;
    }
  }
  return result;
}

// N16 helper: collapse consecutive CLICK steps on the same element recorded with different
// aria-label XPath forms. The recorder emits both //*[@aria-label="X"] and //tag[@aria-label="X"]
// for the same element in some DOM configurations. Keep the tag-qualified form (more specific);
// drop the wildcard //* duplicate. Only fires on empty-value CLICKs.
function collapseAriaLabelDuplicates(steps: ScriptStep[]): ScriptStep[] {
  // Extract aria-label value from XPath patterns like //*[@aria-label="X"] or //tag[@aria-label="X"]
  function xpathAriaLabel(loc: string): string | null {
    const m = (loc ?? '').match(/@aria-label=["']([^"']+)["']/);
    return m ? m[1] : null;
  }
  function isWildcardXPath(loc: string): boolean {
    return (loc ?? '').startsWith('//*[@aria-label=');
  }
  const result: ScriptStep[] = [];
  let i = 0;
  while (i < steps.length) {
    const cur  = steps[i];
    const next = steps[i + 1];
    const curKw  = (cur.keyword  ?? '').toUpperCase().trim();
    const nextKw = (next?.keyword ?? '').toUpperCase().trim();
    if (
      curKw === 'CLICK' && nextKw === 'CLICK' && next &&
      !cur.value && !next.value &&
      cur.locatorType === 'xpath' && next.locatorType === 'xpath'
    ) {
      const curAl  = xpathAriaLabel(cur.locator ?? '');
      const nextAl = xpathAriaLabel(next.locator ?? '');
      if (curAl && nextAl && curAl === nextAl) {
        // Same aria-label — keep the tag-qualified one, drop the //* wildcard
        const keepCur  = !isWildcardXPath(cur.locator  ?? '');
        const keepNext = !isWildcardXPath(next.locator ?? '');
        if (keepCur && !keepNext) { result.push(cur);  i += 2; continue; }
        if (keepNext && !keepCur) { result.push(next); i += 2; continue; }
        // Both //* or both tag-qualified — keep first, drop second
        result.push(cur); i += 2; continue;
      }
    }
    result.push(cur);
    i++;
  }
  return result;
}

// Detection only — does NOT modify steps.

export interface BoilerplateSuggestion {
  startIndex: number;   // 0-based index of first boilerplate step
  endIndex:   number;   // 0-based index of last boilerplate step (inclusive)
  stepCount:  number;
  type:       'login';
  label:      string;
}

export function detectBoilerplate(steps: ScriptStep[]): BoilerplateSuggestion[] {
  const suggestions: BoilerplateSuggestion[] = [];
  if (!steps || steps.length < 3) return suggestions;

  const head = steps.slice(0, Math.min(12, steps.length));
  let userIdx = -1, passIdx = -1, loginIdx = -1;

  for (let i = 0; i < head.length; i++) {
    const s   = head[i];
    const kw  = (s.keyword  ?? '').toLowerCase();
    const loc = (s.locator  ?? '').toLowerCase();
    const val = (s.value    ?? '').toString().toLowerCase();

    if (kw === 'fill' && (loc.includes('username') || loc.includes('user') || loc.includes('email') || val.includes('user'))) {
      userIdx = i;
    }
    if (kw === 'fill' && (loc.includes('password') || loc.includes('pass'))) {
      passIdx = i;
    }
    if (
      (kw === 'click' && (loc.includes('login') || loc.includes('signin') || loc.includes('btnlogin') || loc.includes('submit'))) ||
      (kw === 'press key' && val === 'enter')
    ) {
      loginIdx = i;
    }
  }

  if (userIdx === -1 || passIdx === -1 || loginIdx === -1) return suggestions;
  if (!(userIdx < passIdx && passIdx < loginIdx)) return suggestions;

  // Extend to include immediate post-login nav CLICKs (menu/sidebar items)
  let endIdx = loginIdx;
  const NAV_RE = /^m\d+p\d*$|^nav|^menu|^sidebar/i;
  for (let i = loginIdx + 1; i < head.length && i <= loginIdx + 4; i++) {
    const s = head[i];
    if ((s.keyword ?? '') === 'Click' && NAV_RE.test((s.locator ?? '').trim())) {
      endIdx = i;
    } else {
      break;
    }
  }

  suggestions.push({
    startIndex: userIdx,
    endIndex:   endIdx,
    stepCount:  endIdx - userIdx + 1,
    type:       'login',
    label:      `Login + navigation (${endIdx - userIdx + 1} steps) — wrap in a reusable function?`,
  });

  return suggestions;
}
