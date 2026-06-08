import { describe, it, expect } from 'vitest';
import { parseXmlAccessibilityTree, scoreMobileCandidate, pickBestMobileSelector } from '../dom-scanner-mobile';

const ANDROID_XML = `<?xml version="1.0" encoding="UTF-8"?>
<hierarchy>
  <android.widget.FrameLayout bounds="[0,0][1080,2400]">
    <android.widget.LinearLayout bounds="[0,0][1080,2400]">
      <android.widget.Button
        resource-id="com.example:id/login_button"
        content-desc="Login"
        text="Sign In"
        class="android.widget.Button"
        bounds="[100,900][980,1060]"
        enabled="true"
        clickable="true"
      />
      <android.widget.EditText
        resource-id="com.example:id/username_field"
        hint="Enter username"
        class="android.widget.EditText"
        bounds="[100,700][980,860]"
        enabled="true"
      />
    </android.widget.LinearLayout>
  </android.widget.FrameLayout>
</hierarchy>`;

describe('parseXmlAccessibilityTree', () => {
  it('extracts interactive elements', () => {
    const candidates = parseXmlAccessibilityTree(ANDROID_XML);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
  });

  it('maps resource-id to testId field', () => {
    const candidates = parseXmlAccessibilityTree(ANDROID_XML);
    const btn = candidates.find(c => c.testId?.includes('login_button'));
    expect(btn).toBeDefined();
  });

  it('maps content-desc to ariaLabel field', () => {
    const candidates = parseXmlAccessibilityTree(ANDROID_XML);
    const btn = candidates.find(c => c.ariaLabel === 'Login');
    expect(btn).toBeDefined();
  });

  it('maps hint to placeholder field', () => {
    const candidates = parseXmlAccessibilityTree(ANDROID_XML);
    const input = candidates.find(c => c.placeholder === 'Enter username');
    expect(input).toBeDefined();
  });
});

describe('scoreMobileCandidate', () => {
  it('scores high when testId matches', () => {
    const profile = { testId: 'com.example:id/login_button', ariaLabel: 'Login', text: 'Sign In', role: 'android.widget.Button', classes: [], placeholder: null, tag: 'android.widget.Button', parentTag: null, parentId: null, parentClass: null, domDepth: 3, siblingIndex: 0, capturedAt: '', capturedFrom: 'manual' as const };
    const candidate = { testId: 'com.example:id/login_button', ariaLabel: null, text: null, role: null, classes: [], placeholder: null, tag: 'android.widget.Button', parentTag: null, parentId: null, parentClass: null, domDepth: 3, siblingIndex: 0 };
    const score = scoreMobileCandidate(profile, candidate);
    expect(score).toBeGreaterThanOrEqual(75);
  });

  it('scores low when nothing matches', () => {
    const profile = { testId: 'com.example:id/login_button', ariaLabel: 'Login', text: 'Sign In', role: 'android.widget.Button', classes: [], placeholder: null, tag: 'android.widget.Button', parentTag: null, parentId: null, parentClass: null, domDepth: 3, siblingIndex: 0, capturedAt: '', capturedFrom: 'manual' as const };
    const candidate = { testId: null, ariaLabel: null, text: null, role: null, classes: [], placeholder: null, tag: 'android.view.View', parentTag: null, parentId: null, parentClass: null, domDepth: 10, siblingIndex: 5 };
    const score = scoreMobileCandidate(profile, candidate);
    expect(score).toBeLessThan(50);
  });
});

describe('pickBestMobileSelector', () => {
  it('prefers accessibility-id when content-desc available', () => {
    const candidate = { testId: null, ariaLabel: 'Login', text: 'Sign In', role: 'android.widget.Button', classes: [], placeholder: null, tag: 'android.widget.Button', parentTag: null, parentId: null, parentClass: null, domDepth: 2, siblingIndex: 0 };
    const { selector, selectorType } = pickBestMobileSelector(candidate, 'android');
    expect(selectorType).toBe('accessibility-id');
    expect(selector).toBe('Login');
  });

  it('prefers resource-id when available', () => {
    const candidate = { testId: 'com.example:id/btn', ariaLabel: null, text: 'OK', role: null, classes: [], placeholder: null, tag: 'android.widget.Button', parentTag: null, parentId: null, parentClass: null, domDepth: 2, siblingIndex: 0 };
    const { selector, selectorType } = pickBestMobileSelector(candidate, 'android');
    expect(selectorType).toBe('resource-id');
  });
});
