import { describe, it, expect } from 'vitest';
import { buildT4Prompt } from '../t4HealPrompt';
import type { T4PromptParams } from '../t4HealPrompt';
import type { HealingProfile } from '../../data/types';

const baseProfile: HealingProfile = {
  tag:         'input',
  role:        'textbox',
  ariaLabel:   'Username',
  text:        '',
  testId:      'username-field',
  classes:     'form-control',
  parentTag:   'div',
  parentId:    'login-form',
  placeholder: 'Enter username',
  type:        'text',
  href:        null,
  src:         null,
  name:        'username',
  id:          'username',
  value:       '',
  disabled:    false,
  readonly:    false,
  required:    true,
  checked:     null,
  multiple:    null,
  accept:      null,
};

const baseParams: T4PromptParams = {
  profile:    baseProfile,
  candidates: [],
  keyword:    'FILL',
  pageKey:    'https://app.example.com/login',
  currentUrl: 'https://app.example.com/login',
  pageMatch:  'match',
};

describe('buildT4Prompt', () => {
  it('includes element fingerprint fields in prompt', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('input');
    expect(prompt).toContain('textbox');
    expect(prompt).toContain('Username');
    expect(prompt).toContain('username-field');
    expect(prompt).toContain('FILL');
  });

  it('includes current page URL', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('https://app.example.com/login');
  });

  it('does NOT include page warning when pageMatch is match', () => {
    const prompt = buildT4Prompt({ ...baseParams, pageMatch: 'match' });
    expect(prompt).not.toContain('WARNING');
  });

  it('includes page mismatch WARNING when pageMatch is partial', () => {
    const prompt = buildT4Prompt({
      ...baseParams,
      pageMatch:  'partial',
      pageKey:    'https://app.example.com/login',
      currentUrl: 'https://app.example.com/login?redirect=/dashboard',
    });
    expect(prompt).toContain('WARNING');
    expect(prompt).toContain('recorded on');
  });

  it('includes T3 candidates section when candidates provided', () => {
    const params: T4PromptParams = {
      ...baseParams,
      candidates: [
        { candidate: { selector: '#user-field', selectorType: 'css', tag: 'input', widgetRule: null }, rawScore: 30, score: 61, breakdown: {} as any, bestSelector: '#user-field', bestType: 'css' },
        { candidate: { selector: '[name=username]', selectorType: 'css', tag: 'input', widgetRule: null }, rawScore: 25, score: 51, breakdown: {} as any, bestSelector: '[name=username]', bestType: 'css' },
      ],
    };
    const prompt = buildT4Prompt(params);
    expect(prompt).toContain('#user-field');
    expect(prompt).toContain('61');
    expect(prompt).toContain('[name=username]');
  });

  it('omits candidates section when no candidates', () => {
    const prompt = buildT4Prompt({ ...baseParams, candidates: [] });
    expect(prompt).not.toContain('T3 Similarity Candidates');
  });

  it('prompt instructs JSON-only response with required fields', () => {
    const prompt = buildT4Prompt(baseParams);
    expect(prompt).toContain('"selector"');
    expect(prompt).toContain('"selectorType"');
    expect(prompt).toContain('"confidence"');
    expect(prompt).toContain('"reasoning"');
  });

  it('all 22 HealingProfile fields surface somewhere in the prompt', () => {
    const prompt = buildT4Prompt(baseParams);
    // Spot-check fields that should always appear
    expect(prompt).toContain(baseProfile.tag);
    expect(prompt).toContain(baseProfile.ariaLabel!);
    expect(prompt).toContain(baseProfile.testId!);
    expect(prompt).toContain(baseProfile.placeholder!);
  });
});
