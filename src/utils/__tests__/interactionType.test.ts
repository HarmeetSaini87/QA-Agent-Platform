import { describe, it, expect } from 'vitest';
import { requiredClasses, classifyElement, isCompatible } from '../interactionType';

describe('requiredClasses', () => {
  it('maps action keywords to required interaction classes', () => {
    expect(requiredClasses('FILL')).toEqual(['fillable']);
    expect(requiredClasses('CLICK')).toEqual(['clickable']);
    expect(requiredClasses('SELECT')).toEqual(['selectable']);
    expect(requiredClasses('CHECK')).toEqual(['checkable']);
    expect(requiredClasses('DATE PICKER')).toEqual(['fillable', 'clickable']);
  });
  it('returns null (relaxed) for asserts, no-locator, and unknown keywords', () => {
    expect(requiredClasses('ASSERT TOAST')).toBeNull();
    expect(requiredClasses('GOTO')).toBeNull();
    expect(requiredClasses('SOMETHING NEW')).toBeNull();
    expect(requiredClasses('')).toBeNull();
  });
});

describe('classifyElement', () => {
  it('classifies a text input as fillable', () => {
    expect(classifyElement({ tag: 'input', type: 'text' })).toEqual(['fillable']);
  });
  it('classifies a button as clickable only', () => {
    expect(classifyElement({ tag: 'button' })).toEqual(['clickable']);
  });
  it('classifies a select as selectable', () => {
    expect(classifyElement({ tag: 'select' })).toContain('selectable');
  });
  it('classifies a checkbox as checkable', () => {
    expect(classifyElement({ tag: 'input', type: 'checkbox' })).toEqual(['checkable']);
  });
  it('classifies an anchor with href as clickable', () => {
    expect(classifyElement({ tag: 'a', href: '/x' })).toEqual(['clickable']);
  });
  it('classifies contenteditable as fillable', () => {
    expect(classifyElement({ tag: 'div', contentEditable: true })).toEqual(['fillable']);
  });
});

describe('isCompatible', () => {
  it('rejects FILL against a button (D1)', () => {
    expect(isCompatible('FILL', ['clickable'])).toBe(false);
  });
  it('accepts FILL against a fillable input', () => {
    expect(isCompatible('FILL', ['fillable'])).toBe(true);
  });
  it('accepts CLICK against a broad clickable (anchor)', () => {
    expect(isCompatible('CLICK', ['clickable'])).toBe(true);
  });
  it('accepts DATE PICKER against either fillable or clickable', () => {
    expect(isCompatible('DATE PICKER', ['fillable'])).toBe(true);
    expect(isCompatible('DATE PICKER', ['clickable'])).toBe(true);
  });
  it('is relaxed (true) for unknown/assert keywords regardless of element', () => {
    expect(isCompatible('ASSERT TOAST', ['clickable'])).toBe(true);
    expect(isCompatible('GOTO', [])).toBe(true);
  });
  it('does NOT gate when classification is unknown (empty/undefined) — only known-wrong types are rejected', () => {
    expect(isCompatible('FILL', [])).toBe(true);          // unknown → allow (don't over-reject)
    expect(isCompatible('FILL', undefined)).toBe(true);   // unknown → allow
    expect(isCompatible('FILL', ['clickable'])).toBe(false); // KNOWN wrong type → still rejected (D1)
  });
});

describe('Phase 2 new keywords in KEYWORD_REQUIRED', () => {
  it('TOGGLE requires checkable', () => {
    expect(requiredClasses('TOGGLE')).toEqual(['checkable']);
    expect(isCompatible('TOGGLE', ['checkable'])).toBe(true);
    expect(isCompatible('TOGGLE', ['clickable'])).toBe(false);
  });
  it('RICH TEXT requires fillable', () => {
    expect(requiredClasses('RICH TEXT')).toEqual(['fillable']);
    expect(isCompatible('RICH TEXT', ['fillable'])).toBe(true);
    expect(isCompatible('RICH TEXT', ['clickable'])).toBe(false);
  });
  it('MULTISELECT requires selectable', () => {
    expect(requiredClasses('MULTISELECT')).toEqual(['selectable']);
  });
  it('STAR RATING requires clickable', () => {
    expect(requiredClasses('STAR RATING')).toEqual(['clickable']);
  });
  it('SLIDER requires fillable', () => {
    expect(requiredClasses('SLIDER')).toEqual(['fillable']);
  });
});
