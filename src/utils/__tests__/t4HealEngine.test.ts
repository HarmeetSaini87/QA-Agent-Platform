import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { HealingProfile } from '../../data/types';

// ── Hoisted mocks ──────────────────────────────────────────────────────────────

vi.mock('../nlProvider', () => ({
  nlRawPrompt: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn(),
    existsSync: vi.fn().mockReturnValue(true),
    readFileSync: vi.fn().mockReturnValue('{}'),
  };
});

vi.mock('../store', () => ({
  readAll:  vi.fn().mockReturnValue([]),
  upsert:   vi.fn(),
  SETTINGS: 'settings',
}));

import { nlRawPrompt } from '../nlProvider';
import * as store from '../store';
import { runT4Heal } from '../t4HealEngine';
import type { T4HealParams } from '../t4HealEngine';

const baseProfile: HealingProfile = {
  tag:          'button',
  text:         'Save',
  ariaLabel:    'Save',
  role:         'button',
  classes:      ['btn', 'btn-primary'],
  placeholder:  null,
  testId:       null,
  parentTag:    'form',
  parentId:     'main-form',
  parentClass:  null,
  domDepth:     3,
  siblingIndex: 0,
  capturedAt:   '2026-06-30T10:00:00.000Z',
  capturedFrom: 'recorder',
  widgetRule:   null,
};

const baseParams: T4HealParams = {
  locatorId:       'loc-123',
  projectId:       'proj-1',
  profile:         baseProfile,
  candidates:      [],
  keyword:         'CLICK',
  pageKey:         'https://app.example.com/patients/123/edit',
  currentUrl:      'https://app.example.com/patients/456/edit',
  stepOrder:       3,
  locatorName:     'Save Button',
  oldSelector:     '#save-btn',
  oldSelectorType: 'css',
};

const enabledSettings = [{
  t4LlmConfig: { enabled: true, provider: 'anthropic', apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', timeoutMs: 5000 },
}];

const validLlmResponse = JSON.stringify({
  selector:      '[aria-label="Save"]',
  selectorType:  'css',
  confidence:    0.88,
  reasoning:     'aria-label is stable and matches recorded fingerprint',
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('runT4Heal', () => {
  it('returns immediately when t4LlmConfig is absent', async () => {
    (store.readAll as any).mockReturnValue([{}]);
    await runT4Heal(baseParams);
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('returns immediately when enabled is false', async () => {
    (store.readAll as any).mockReturnValue([{ t4LlmConfig: { enabled: false } }]);
    await runT4Heal(baseParams);
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('skips when page is mismatch (different hostname)', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    await runT4Heal({ ...baseParams, currentUrl: 'https://other-domain.com/patients/edit' });
    expect(nlRawPrompt).not.toHaveBeenCalled();
  });

  it('skips and does not throw on LLM timeout', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockRejectedValue(new Error('AbortError: timeout'));
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('skips and does not throw on invalid JSON response', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue('not valid json here');
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('skips when selector fails syntax gate', async () => {
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(JSON.stringify({
      selector: '[[invalid css<<<',
      selectorType: 'css',
      confidence: 0.5,
      reasoning: 'bad',
    }));
    await expect(runT4Heal(baseParams)).resolves.toBeUndefined();
  });

  it('writes HealingProposal with source t4-llm and t4Meta on success', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    await runT4Heal(baseParams);

    expect(fs.writeFileSync).toHaveBeenCalled();
    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.source).toBe('t4-llm');
    expect(written.status).toBe('pending-review');
    expect(written.newSelector).toBe('[aria-label="Save"]');
    expect(written.t4Meta).toBeDefined();
    expect(written.t4Meta.provider).toBe('anthropic');
    expect(written.t4Meta.llmConfidence).toBe(0.88);
    expect(written.t4Meta.reasoning).toContain('aria-label');
    expect(written.t4Meta.gateResult.syntaxValid).toBe(true);
    expect(written.t4Meta.gateResult.interactionTypeCompatible).toBe(true);
  });

  it('sets candidatesConsidered to 0 when no T3 candidates passed', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    await runT4Heal({ ...baseParams, candidates: [] });

    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.t4Meta.candidatesConsidered).toBe(0);
  });

  it('sets pageMatch to partial when route matches but params differ', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    await runT4Heal({
      ...baseParams,
      pageKey:    'https://app.example.com/patients/123/edit',
      currentUrl: 'https://app.example.com/patients/456/edit',
    });

    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.t4Meta.pageMatch).toBe('partial');
  });

  it('sets candidatesConsidered to 3 when three T3 candidates passed', async () => {
    const fs = await import('fs');
    (store.readAll as any).mockReturnValue(enabledSettings);
    (nlRawPrompt as any).mockResolvedValue(validLlmResponse);

    const fakeCandidates = [
      { candidate: { selector: '#a', selectorType: 'css', tag: 'button', widgetRule: null }, rawScore: 30, score: 62, breakdown: {} as any, bestSelector: '#a', bestType: 'css' },
      { candidate: { selector: '#b', selectorType: 'css', tag: 'button', widgetRule: null }, rawScore: 28, score: 57, breakdown: {} as any, bestSelector: '#b', bestType: 'css' },
      { candidate: { selector: '#c', selectorType: 'css', tag: 'button', widgetRule: null }, rawScore: 25, score: 51, breakdown: {} as any, bestSelector: '#c', bestType: 'css' },
    ];

    await runT4Heal({ ...baseParams, candidates: fakeCandidates });

    const written = JSON.parse((fs.writeFileSync as any).mock.calls[0][1]);
    expect(written.t4Meta.candidatesConsidered).toBe(3);
  });
});
