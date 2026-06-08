import { describe, it, expect } from 'vitest';
import type { RunRecord } from '../../ui/helpers/types';
import type { Locator } from '../../data/types';

describe('RunRecord mobile fields', () => {
  it('accepts mobile-web platform', () => {
    const r: RunRecord = {
      runId: 'r1', planPath: '', planId: '', startedAt: '', status: 'done',
      exitCode: 0, output: [], tests: [], passed: 0, failed: 0, total: 0,
      platform: 'mobile-web',
      device: 'iPhone 15 Pro',
      deviceOS: 'iOS 17',
      mobileProvider: 'local',
      matrixRunId: 'mx-001',
    };
    expect(r.platform).toBe('mobile-web');
    expect(r.device).toBe('iPhone 15 Pro');
    expect(r.mobileProvider).toBe('local');
  });

  it('accepts mobile-app platform', () => {
    const r: RunRecord = {
      runId: 'r2', planPath: '', planId: '', startedAt: '', status: 'done',
      exitCode: 0, output: [], tests: [], passed: 0, failed: 0, total: 0,
      platform: 'mobile-app',
      device: 'Galaxy S24',
      deviceOS: 'Android 14',
      mobileProvider: 'pcloudy',
    };
    expect(r.platform).toBe('mobile-app');
  });

  it('existing RunRecord without mobile fields is valid', () => {
    const r: RunRecord = {
      runId: 'r3', planPath: '', planId: '', startedAt: '', status: 'done',
      exitCode: 0, output: [], tests: [], passed: 0, failed: 0, total: 0,
    };
    expect(r.platform).toBeUndefined();
  });
});

describe('Locator mobile fields', () => {
  it('accepts android platform', () => {
    const l: Partial<Locator> = {
      platform: 'android',
      selectorType: 'accessibility-id',
      appPackage: 'com.example.app',
      screenName: 'LoginScreen',
    };
    expect(l.platform).toBe('android');
    expect(l.selectorType).toBe('accessibility-id');
  });

  it('accepts all new mobile selectorTypes', () => {
    const types: Locator['selectorType'][] = [
      'accessibility-id', 'android-uiautomator',
      'class-chain', 'resource-id', 'predicate-string',
    ];
    expect(types).toHaveLength(5);
  });

  it('existing web locator without mobile fields is valid', () => {
    const l: Partial<Locator> = { selectorType: 'css' };
    expect(l.platform).toBeUndefined();
  });
});
