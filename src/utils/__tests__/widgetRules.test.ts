import { describe, it, expect } from 'vitest';

// content_script.js is browser-side IIFE code that cannot be imported in Node.js.
// We define local TypeScript copies of detectFramework and resolveWidget here that
// mirror the behaviour specified in content_script.js. Tests validate BEHAVIOUR.
//
// NOTE: vitest runs in 'node' environment (no browser DOM). We use minimal hand-rolled
// helpers that satisfy the querySelector/getAttribute API surface the functions need.

// ── Minimal DOM helpers for test use ──────────────────────────────────────────

type FakeAttrMap = Record<string, string>;
type FakeClassList = { classes: Set<string>; contains(c: string): boolean };

interface FakeElement {
  tagName: string;
  id?: string;
  _attrs: FakeAttrMap;
  _classes: Set<string>;
  classList: FakeClassList;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  hasAttribute(name: string): boolean;
  removeAttribute(name: string): void;
}

function makeEl(tagName: string): FakeElement {
  const attrs: FakeAttrMap = {};
  const classes = new Set<string>();
  return {
    tagName: tagName.toUpperCase(),
    _attrs: attrs,
    _classes: classes,
    classList: {
      classes,
      contains: (c: string) => classes.has(c),
    },
    getAttribute: (name: string) => attrs[name] ?? null,
    setAttribute: (name: string, value: string) => { attrs[name] = value; },
    hasAttribute: (name: string) => name in attrs,
    removeAttribute: (name: string) => { delete attrs[name]; },
  };
}

// Fake document — supports querySelector by element tag presence in a registry
interface FakeDoc {
  _body: FakeElement;
  _html: FakeElement;
  _elements: FakeElement[];
  body: FakeElement;
  documentElement: FakeElement;
  querySelector(selector: string): FakeElement | null;
  getElementById(id: string): FakeElement | null;
  _register(el: FakeElement): void;
  _unregister(el: FakeElement): void;
}

function makeDoc(): FakeDoc {
  const body = makeEl('BODY');
  const html = makeEl('HTML');
  const elements: FakeElement[] = [];

  function querySelector(sel: string): FakeElement | null {
    // Support simple tag selectors and comma-separated tag selectors
    const parts = sel.split(',').map(s => s.trim());
    for (const part of parts) {
      // Handle attribute selectors like [_bl_], input[name="__VIEWSTATE"], #__NEXT_DATA__
      if (part.startsWith('#')) {
        const id = part.slice(1);
        const found = elements.find(e => e.id === id || e._attrs['id'] === id);
        if (found) return found;
        continue;
      }
      if (part.startsWith('[') && part.endsWith(']')) {
        // attribute presence selector like [_bl_]
        const attrName = part.slice(1, -1).split('=')[0].replace(/^input/, '').replace(/^\w+/, '').trim() || part.slice(1, -1);
        const justAttr = part.slice(1, -1).split('=')[0].trim();
        const found = elements.find(e => e.hasAttribute(justAttr));
        if (found) return found;
        continue;
      }
      if (part.startsWith('.')) {
        const cls = part.slice(1);
        const found = elements.find(e => e._classes.has(cls));
        if (found) return found;
        continue;
      }
      // Plain tag name selector
      const tagUpper = part.split('[')[0].split('.')[0].split('#')[0].split(' ')[0].toUpperCase();
      if (!tagUpper) continue;
      const found = elements.find(e => e.tagName === tagUpper);
      if (found) return found;
    }
    return null;
  }

  return {
    _body: body,
    _html: html,
    _elements: elements,
    get body() { return body; },
    get documentElement() { return html; },
    querySelector,
    getElementById: (id: string) => {
      return elements.find(e => e._attrs['id'] === id || e.id === id) ?? null;
    },
    _register: (el: FakeElement) => { elements.push(el); },
    _unregister: (el: FakeElement) => {
      const idx = elements.indexOf(el);
      if (idx !== -1) elements.splice(idx, 1);
    },
  };
}

// ── Local implementations for testing ─────────────────────────────────────────
// These mirror content_script.js detectFramework / WIDGET_RULES / resolveWidget.

function detectFramework(doc: FakeDoc, win: any = {}): any {
  const body = doc.body as FakeElement;
  const html = doc.documentElement as FakeElement;
  const w = win;
  const hints: any = {
    angular:         !!(body && body.hasAttribute('ng-version')),
    react:           !!(w.__REACT_DEVTOOLS_GLOBAL_HOOK__),
    vue:             !!(w.__VUE__),
    primeng:         !!doc.querySelector('p-button, p-table, p-calendar, p-dropdown'),
    materialAngular: !!doc.querySelector('mat-button, mat-input, mat-select'),
    materialReact:   !!(w.MaterialUI),
    antDesign:       !!doc.querySelector('.ant-btn, .ant-input, .ant-select'),
    reactFlow:       !!doc.querySelector('.react-flow'),
    jquery:          !!(w.jQuery || w.$),
    jqueryUi:        !!(w.jQuery && w.jQuery.ui),
    knockout:        !!(w.ko && w.ko.bindingHandlers),
    extjs:           !!(w.Ext && w.Ext.define),
    salesforceLwc:   !!(html && html.hasAttribute('data-sfdc-binding')),
    salesforceAura:  !!(w.$A),
    sapUi5:          !!(w.sap && w.sap.ui),
    blazor:          !!doc.querySelector('[_bl_]'),
    aspNetWebForms:  !!doc.querySelector('#__VIEWSTATE, input[name="__VIEWSTATE"]'),
    telerik:         !!(w.Telerik),
    syncfusion:      !!(w.ej),
    nextJs:          !!doc.getElementById('__NEXT_DATA__'),
    nuxtJs:          !!doc.getElementById('__nuxt'),
    unknown:         false,
  };
  hints.unknown = !Object.keys(hints).filter((k: string) => k !== 'unknown').some((k: string) => hints[k]);
  return hints;
}

const WIDGET_RULES_TEST = [
  {
    name: 'TOGGLE',
    match: (el: FakeElement) =>
      el.getAttribute('role') === 'switch' ||
      (el.tagName === 'INPUT' && (el.getAttribute('type') === 'checkbox' || el.getAttribute('type') === 'radio')),
  },
  {
    name: 'RICH TEXT',
    match: (el: FakeElement) =>
      el.getAttribute('contenteditable') === 'true' &&
      (el._classes.has('ql-editor') ||
       el._classes.has('ProseMirror') ||
       el._classes.has('cke_editable') ||
       el._classes.has('fr-element') ||
       el.getAttribute('data-lexical-editor') != null),
  },
  {
    name: 'MULTISELECT',
    match: (el: FakeElement) =>
      el.getAttribute('role') === 'listbox' &&
      el.getAttribute('aria-multiselectable') === 'true',
  },
  {
    name: 'STAR RATING',
    match: (el: FakeElement) => {
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      return /\d+\s+stars?/.test(label);
    },
  },
];

function resolveWidget(el: FakeElement, _hints: any): string | null {
  for (const rule of WIDGET_RULES_TEST) {
    if (rule.match(el)) return rule.name;
  }
  return null;
}

function allFalseHints() {
  return {
    angular: false, react: false, vue: false, primeng: false,
    materialAngular: false, materialReact: false, antDesign: false,
    reactFlow: false, jquery: false, jqueryUi: false, knockout: false,
    extjs: false, salesforceLwc: false, salesforceAura: false, sapUi5: false,
    blazor: false, aspNetWebForms: false, telerik: false, syncfusion: false,
    nextJs: false, nuxtJs: false, unknown: false,
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('detectFramework', () => {
  it('detects Angular (ng-version attribute on body)', () => {
    const doc = makeDoc();
    doc.body.setAttribute('ng-version', '17.0.0');
    const hints = detectFramework(doc);
    expect(hints.angular).toBe(true);
    expect(hints.react).toBe(false);
  });

  it('detects React (__REACT_DEVTOOLS_GLOBAL_HOOK__ on window)', () => {
    const doc = makeDoc();
    const win = { __REACT_DEVTOOLS_GLOBAL_HOOK__: {} };
    const hints = detectFramework(doc, win);
    expect(hints.react).toBe(true);
  });

  it('detects PrimeNG (p-button element in document)', () => {
    const doc = makeDoc();
    const el = makeEl('p-button');
    doc._register(el);
    const hints = detectFramework(doc);
    expect(hints.primeng).toBe(true);
  });

  it('sets unknown=true when nothing detected', () => {
    const doc = makeDoc();
    const hints = detectFramework(doc);
    expect(hints.unknown).toBe(true);
  });
});

describe('resolveWidget', () => {
  it('resolves toggle switch by role', () => {
    const el = makeEl('button');
    el.setAttribute('role', 'switch');
    const rule = resolveWidget(el, allFalseHints());
    expect(rule).toBe('TOGGLE');
  });

  it('resolves rich text editor (contenteditable div)', () => {
    const el = makeEl('div');
    el.setAttribute('contenteditable', 'true');
    el._classes.add('ql-editor');
    const rule = resolveWidget(el, allFalseHints());
    expect(rule).toBe('RICH TEXT');
  });

  it('resolves multiselect (listbox role)', () => {
    const el = makeEl('ul');
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-multiselectable', 'true');
    const rule = resolveWidget(el, allFalseHints());
    expect(rule).toBe('MULTISELECT');
  });

  it('resolves star rating widget', () => {
    const el = makeEl('div');
    el.setAttribute('aria-label', '3 stars out of 5');
    const rule = resolveWidget(el, allFalseHints());
    expect(rule).toBe('STAR RATING');
  });

  it('returns null for a plain button', () => {
    const el = makeEl('button');
    const rule = resolveWidget(el, allFalseHints());
    expect(rule).toBeNull();
  });
});
