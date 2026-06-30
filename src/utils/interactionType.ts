/**
 * interactionType.ts — Phase 0 heal-safety taxonomy (pure; no DOM/HTTP).
 * Single source of truth for keyword↔element interaction-class compatibility.
 * Mirrored (read-only) into the browser DOM scanner in healingEngine.ts.
 */

export type InteractionClass = 'fillable' | 'clickable' | 'selectable' | 'checkable';

// Required interaction class(es) per keyword. null = relaxed (no gate).
const KEYWORD_REQUIRED: Record<string, InteractionClass[]> = {
  FILL: ['fillable'],
  'UPLOAD FILE': ['fillable'],
  'FILE CHOOSER': ['fillable'],
  CLICK: ['clickable'],
  DBLCLICK: ['clickable'],
  'RIGHT CLICK': ['clickable'],
  HOVER: ['clickable'],
  'DRAG DROP': ['clickable'],
  FOCUS: ['clickable'],
  SELECT: ['selectable'],
  'COMBOBOX SELECT': ['selectable'],
  CHECK: ['checkable'],
  UNCHECK: ['checkable'],
  'DATE PICKER': ['fillable', 'clickable'],
  // Phase 2 widget keywords
  'TOGGLE':      ['checkable'],
  'RICH TEXT':   ['fillable'],
  'MULTISELECT': ['selectable'],
  'STAR RATING': ['clickable'],
  'SLIDER':      ['fillable'],   // Phase 3 stub — registered now so the gate exists
};

export function requiredClasses(keyword: string): InteractionClass[] | null {
  const k = (keyword || '').toUpperCase().trim();
  return KEYWORD_REQUIRED[k] ?? null;
}

export interface ElementShape {
  tag: string;
  type?: string | null;            // input type attr
  role?: string | null;
  href?: string | null;
  contentEditable?: boolean;
  hasOnclick?: boolean;
  hasTabindex?: boolean;
  hasForAttr?: boolean;            // label[for]
}

const FILL_INPUT_TYPES = new Set([
  '', 'text', 'email', 'password', 'search', 'tel', 'url', 'number',
  'date', 'datetime-local', 'month', 'week', 'time',
]);

export function classifyElement(el: ElementShape): InteractionClass[] {
  const out = new Set<InteractionClass>();
  const tag = (el.tag || '').toLowerCase();
  const type = (el.type || '').toLowerCase();
  const role = (el.role || '').toLowerCase();

  // fillable
  if ((tag === 'input' && FILL_INPUT_TYPES.has(type)) || tag === 'textarea' || el.contentEditable) {
    out.add('fillable');
  }
  if (tag === 'input' && type === 'file') out.add('fillable');

  // selectable
  if (tag === 'select' || role === 'combobox' || role === 'listbox') out.add('selectable');

  // checkable
  if ((tag === 'input' && (type === 'checkbox' || type === 'radio')) ||
      role === 'checkbox' || role === 'radio' || role === 'switch') {
    out.add('checkable');
  }

  // clickable (intentionally broad — clicking is rarely "wrong")
  if (tag === 'button' || (tag === 'a' && el.href != null) || tag === 'summary' ||
      role === 'button' || role === 'link' || role === 'menuitem' || role === 'tab' ||
      (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type)) ||
      (tag === 'label' && el.hasForAttr) || el.hasOnclick || el.hasTabindex) {
    out.add('clickable');
  }

  return Array.from(out);
}

export function isCompatible(keyword: string, candidateClasses: string[] | null | undefined): boolean {
  const req = requiredClasses(keyword);
  if (req === null) return true;                          // relaxed: keyword has no element-type requirement
  // Unknown classification (field absent/empty) → do NOT gate. Only reject elements we KNOW are the
  // wrong type (e.g. a button [clickable] for a FILL). Fixes over-rejection of candidates that
  // predate interactionClasses tagging; the real DOM scanner always populates this field.
  if (!candidateClasses || candidateClasses.length === 0) return true;
  return req.some(r => candidateClasses.includes(r));
}
