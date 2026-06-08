import type { HealingProfile } from '../data/types';

export interface MobileDomCandidate {
  testId:       string | null;
  ariaLabel:    string | null;
  text:         string | null;
  role:         string | null;
  classes:      string[];
  placeholder:  string | null;
  tag:          string;
  parentTag:    string | null;
  parentId:     string | null;
  parentClass:  string | null;
  domDepth:     number;
  siblingIndex: number;
}

export function parseXmlAccessibilityTree(xml: string): MobileDomCandidate[] {
  const candidates: MobileDomCandidate[] = [];
  const INTERACTIVE_CLASSES = [
    'android.widget.Button', 'android.widget.EditText', 'android.widget.TextView',
    'android.widget.CheckBox', 'android.widget.RadioButton', 'android.widget.Switch',
    'android.widget.ImageButton', 'XCUIElementTypeButton', 'XCUIElementTypeTextField',
    'XCUIElementTypeSecureTextField', 'XCUIElementTypeSwitch', 'XCUIElementTypeCell',
  ];

  const elementRe = /<([a-zA-Z.]+)[^>]+>/g;
  let match: RegExpExecArray | null;
  let depth = 0;
  const siblingCounters: Map<number, number> = new Map();

  while ((match = elementRe.exec(xml)) !== null) {
    const tag = match[1];
    const attrs = match[0];

    const getAttr = (name: string): string | null => {
      const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return m ? m[1] || null : null;
    };

    const clickable = getAttr('clickable');
    const enabled   = getAttr('enabled');
    const isInteractive = INTERACTIVE_CLASSES.includes(tag) || clickable === 'true';
    if (!isInteractive || enabled === 'false') continue;

    const resourceId  = getAttr('resource-id');
    const contentDesc = getAttr('content-desc');
    const text        = getAttr('text');
    const hint        = getAttr('hint');

    const siblingIndex = siblingCounters.get(depth) ?? 0;
    siblingCounters.set(depth, siblingIndex + 1);

    candidates.push({
      testId:      resourceId ? resourceId.split('/').pop() ?? resourceId : null,
      ariaLabel:   contentDesc,
      text:        text || null,
      role:        tag,
      classes:     [tag],
      placeholder: hint,
      tag,
      parentTag:   null,
      parentId:    null,
      parentClass: null,
      domDepth:    depth,
      siblingIndex,
    });
  }

  return candidates;
}

export function scoreMobileCandidate(
  profile: HealingProfile,
  candidate: MobileDomCandidate,
): number {
  const WEIGHTS = { testId: 10, ariaLabel: 9, text: 8, role: 7, placeholder: 5, parentTag: 3, domDepth: 2, siblingIndex: 1 };
  const MAX = Object.values(WEIGHTS).reduce((s, w) => s + w, 0);
  let raw = 0;

  if (profile.testId && candidate.testId) {
    const profileId  = profile.testId.split('/').pop() ?? profile.testId;
    const candidateId = candidate.testId.split('/').pop() ?? candidate.testId;
    // resource-id is a unique identifier; an exact match is sufficient on its own
    if (profileId === candidateId) return 100;
  }
  if (profile.ariaLabel && candidate.ariaLabel && profile.ariaLabel === candidate.ariaLabel) raw += WEIGHTS.ariaLabel;
  if (profile.text && candidate.text) {
    const pt = profile.text.toLowerCase().trim();
    const ct = candidate.text.toLowerCase().trim();
    if (ct.includes(pt) || pt.includes(ct)) raw += WEIGHTS.text;
  }
  if (profile.role && candidate.role && profile.role === candidate.role) raw += WEIGHTS.role;
  if (profile.placeholder && candidate.placeholder && profile.placeholder === candidate.placeholder) raw += WEIGHTS.placeholder;
  if (profile.parentTag && candidate.parentTag && profile.parentTag === candidate.parentTag) raw += WEIGHTS.parentTag;
  if (Math.abs((profile.domDepth ?? 0) - candidate.domDepth) <= 2) raw += WEIGHTS.domDepth;
  if (Math.abs((profile.siblingIndex ?? 0) - candidate.siblingIndex) <= 2) raw += WEIGHTS.siblingIndex;

  return Math.round((raw / MAX) * 100);
}

export function pickBestMobileSelector(
  candidate: MobileDomCandidate,
  platform: 'android' | 'ios',
): { selector: string; selectorType: string } {
  if (candidate.testId) return { selector: candidate.testId, selectorType: 'resource-id' };
  if (candidate.ariaLabel) return { selector: candidate.ariaLabel, selectorType: 'accessibility-id' };
  if (candidate.text) {
    if (platform === 'android') return { selector: `new UiSelector().text("${candidate.text}")`, selectorType: 'android-uiautomator' };
    return { selector: `label == "${candidate.text}"`, selectorType: 'predicate-string' };
  }
  return { selector: candidate.tag, selectorType: 'class-chain' };
}
