import type { HealingProfile } from '../data/types';
import type { ScoredCandidate } from './healingEngine';

export interface T4PromptParams {
  profile:    HealingProfile;
  candidates: ScoredCandidate[];   // top-3 from T3 (may be empty)
  keyword:    string;              // FILL, CLICK, SELECT, etc.
  pageKey:    string | null;       // stored URL from locator record
  currentUrl: string;              // page URL at heal time
  pageMatch:  'match' | 'partial' | 'mismatch';
}

export function buildT4Prompt(params: T4PromptParams): string {
  const { profile, candidates, keyword, pageKey, currentUrl, pageMatch } = params;

  const fp = [
    `- Tag:         ${profile.tag ?? '(unknown)'}`,
    `- Role:        ${profile.role ?? '(none)'}`,
    `- Aria-label:  ${profile.ariaLabel ?? '(none)'}`,
    `- Text:        ${profile.text ?? '(none)'}`,
    `- Test-id:     ${profile.testId ?? '(none)'}`,
    `- Classes:     ${profile.classes ?? '(none)'}`,
    `- Parent:      ${profile.parentTag ?? ''}#${profile.parentId ?? ''}`,
    `- Placeholder: ${profile.placeholder ?? '(none)'}`,
    `- Type:        ${profile.type ?? '(none)'}`,
    `- ID:          ${profile.id ?? '(none)'}`,
    `- Name:        ${profile.name ?? '(none)'}`,
    `- Href:        ${profile.href ?? '(none)'}`,
    `- Src:         ${profile.src ?? '(none)'}`,
    `- Disabled:    ${profile.disabled ?? false}`,
    `- Readonly:    ${profile.readonly ?? false}`,
    `- Required:    ${profile.required ?? false}`,
    `- Checked:     ${profile.checked ?? '(none)'}`,
    `- Multiple:    ${profile.multiple ?? '(none)'}`,
    `- Accept:      ${profile.accept ?? '(none)'}`,
    `- Value:       ${profile.value ?? '(none)'}`,
    `- Keyword:     ${keyword}  ← interaction type required`,
  ].join('\n');

  let pageSection = `## Page URL\n${currentUrl}`;
  if (pageMatch === 'partial' && pageKey) {
    pageSection += `\n[WARNING: element was recorded on ${pageKey} — page may differ]`;
  }

  let candidatesSection = '';
  if (candidates.length > 0) {
    const lines = candidates
      .slice(0, 3)
      .map((c, i) => `${i + 1}. ${c.bestSelector}  — score ${c.score}/100`);
    candidatesSection = `\n## T3 Similarity Candidates (scored but below threshold)\n${lines.join('\n')}\n`;
  }

  return `You are a test automation locator recovery assistant.

## Element Fingerprint (recorded when test was written)
${fp}

${pageSection}
${candidatesSection}
## Task
Suggest the single best CSS or XPath selector to uniquely identify this element.
The element must support interaction type: ${keyword}.

Return JSON only:
{
  "selector": "...",
  "selectorType": "css" | "xpath",
  "confidence": 0.0–1.0,
  "reasoning": "one sentence explaining the choice"
}`;
}
