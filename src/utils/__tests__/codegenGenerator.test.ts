import { describe, it, expect } from 'vitest';
import { generateStep } from '../codegenGenerator';

describe('Phase 2 keyword code generation via KEYWORD_RECIPES', () => {
  it('TOGGLE emits click with toggle comment', () => {
    const code = generateStep({ keyword: 'TOGGLE', locator: 'page.locator("#dark-mode")', value: '' });
    expect(code).toContain('click()');
    expect(code).toContain('toggle');
  });

  it('RICH TEXT emits click + select-all + pressSequentially', () => {
    const code = generateStep({ keyword: 'RICH TEXT', locator: 'page.locator("#editor")', value: 'Hello world' });
    expect(code).toContain('click()');
    expect(code).toContain("press('ControlOrMeta+A')");
    expect(code).toContain('pressSequentially');
    expect(code).toContain('Hello world');
  });

  it('MULTISELECT emits getByLabel clicks for each comma-separated option', () => {
    const code = generateStep({ keyword: 'MULTISELECT', locator: 'page.locator("#list")', value: 'Option A, Option B' });
    expect(code).toContain('getByLabel("Option A")');
    expect(code).toContain('getByLabel("Option B")');
    expect(code).toContain('click()');
  });

  it('MULTISELECT with empty value emits no getByLabel calls', () => {
    const code = generateStep({ keyword: 'MULTISELECT', locator: 'page.locator("#list")', value: '' });
    expect(code).not.toContain('getByLabel');
  });

  it('STAR RATING emits getByLabel star click with singular/plural fallback', () => {
    const code = generateStep({ keyword: 'STAR RATING', locator: 'page.locator(".stars")', value: '3' });
    expect(code).toContain('getByLabel("3 star")');
    expect(code).toContain('getByLabel("3 stars")');
    expect(code).toContain('click()');
  });
});
