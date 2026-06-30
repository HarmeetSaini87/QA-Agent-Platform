import { describe, it, expect, vi } from 'vitest';
import { KEYWORD_RECIPES } from '../keywordActions';

describe('KEYWORD_RECIPES', () => {
  it('TOGGLE toCode emits a click comment', () => {
    const code = KEYWORD_RECIPES['TOGGLE'].toCode('page.locator("#sw")', '');
    expect(code).toContain('.click()');
    expect(code).toContain('toggle');
  });

  it('RICH TEXT toCode emits click + ControlOrMeta+A + pressSequentially', () => {
    const code = KEYWORD_RECIPES['RICH TEXT'].toCode('loc', 'Hello world');
    expect(code).toContain("press('ControlOrMeta+A')");
    expect(code).toContain('pressSequentially');
    expect(code).toContain('"Hello world"');
  });

  it('MULTISELECT toCode emits getByLabel calls for each option', () => {
    const code = KEYWORD_RECIPES['MULTISELECT'].toCode('loc', 'Option A, Option B');
    expect(code).toContain('getByLabel("Option A")');
    expect(code).toContain('getByLabel("Option B")');
  });

  it('STAR RATING toCode emits singular + plural fallback', () => {
    const code = KEYWORD_RECIPES['STAR RATING'].toCode('loc', '3');
    expect(code).toContain('"3 star"');
    expect(code).toContain('"3 stars"');
  });

  it('STAR RATING toCode defaults to 1 for invalid value', () => {
    const code = KEYWORD_RECIPES['STAR RATING'].toCode('loc', 'abc');
    expect(code).toContain('"1 star"');
  });

  it('RICH TEXT execute calls click, press, pressSequentially on locator', async () => {
    const loc = { click: vi.fn(), press: vi.fn(), pressSequentially: vi.fn() } as any;
    await KEYWORD_RECIPES['RICH TEXT'].execute(loc, 'hello');
    expect(loc.click).toHaveBeenCalledOnce();
    expect(loc.press).toHaveBeenCalledWith('ControlOrMeta+A');
    expect(loc.pressSequentially).toHaveBeenCalledWith('hello');
  });

  it('TOGGLE execute calls click on locator', async () => {
    const loc = { click: vi.fn() } as any;
    await KEYWORD_RECIPES['TOGGLE'].execute(loc, '');
    expect(loc.click).toHaveBeenCalledOnce();
  });
});
