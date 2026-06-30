import type { Locator } from '@playwright/test';

export interface KeywordRecipe {
  toCode(loc: string, value: string): string;
  execute(locator: Locator, value: string): Promise<void>;
}

export const KEYWORD_RECIPES: Record<string, KeywordRecipe> = {

  TOGGLE: {
    toCode:  (loc)     => `await ${loc}.click(); // toggle`,
    execute: async (l) => { await l.click(); },
  },

  // RICH TEXT — correct Playwright API:
  // .selectAll() does not exist on Locator. Use keyboard shortcut to select all.
  // .type() is deprecated; use .pressSequentially() for character-by-character input
  // which most rich text editors require (they intercept keystrokes, not paste events).
  'RICH TEXT': {
    toCode: (loc, value) => [
      `await ${loc}.click();`,
      `await ${loc}.press('ControlOrMeta+A');`,
      `await ${loc}.pressSequentially(${JSON.stringify(value)});`,
    ].join('\n'),
    execute: async (l, value) => {
      await l.click();
      await l.press('ControlOrMeta+A');
      await l.pressSequentially(value || '');
    },
  },

  // MULTISELECT — use getByLabel to avoid CSS selector injection from user-supplied values.
  // A label containing quotes, brackets, or backslashes breaks '[aria-label="..."]' syntax.
  MULTISELECT: {
    toCode: (loc, value) =>
      (value || '').split(',').filter((v: string) => v.trim() !== '').map((v: string) =>
        `await ${loc}.getByLabel(${JSON.stringify(v.trim())}).click();`
      ).join('\n'),
    execute: async (l, value) => {
      for (const opt of (value || '').split(',').filter(v => v.trim() !== '')) {
        await l.getByLabel(opt.trim()).click();
      }
    },
  },

  // STAR RATING — escape value via getByLabel to avoid selector injection.
  'STAR RATING': {
    toCode: (loc, value) => {
      const n = parseInt(value || '1', 10);
      const stars = isNaN(n) ? 1 : Math.max(1, n);
      return [
        `const _star = ${loc}.getByLabel(${JSON.stringify(`${stars} star`)});`,
        `if (await _star.count() > 0) { await _star.click(); }`,
        `else { await ${loc}.getByLabel(${JSON.stringify(`${stars} stars`)}).click(); }`,
      ].join('\n');
    },
    execute: async (l, value) => {
      const n = parseInt(value || '1', 10);
      const stars = isNaN(n) ? 1 : Math.max(1, n);
      const singular = l.getByLabel(`${stars} star`);
      if (await singular.count() > 0) { await singular.click(); }
      else { await l.getByLabel(`${stars} stars`).click(); }
    },
  },
};
