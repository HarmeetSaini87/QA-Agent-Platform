import type { MobileProvider, DeviceConfig, CloudDevice } from '../provider.interface';
import type { BrowserContext } from '@playwright/test';
import { decryptCredential } from '../mobile-crypto';
import * as fs from 'fs';
import * as path from 'path';

const CONFIG_PATH = path.resolve('data', 'mobile-config.json');

function loadConfig(): Record<string, { username?: string; accessKeyEnc?: string }> {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); } catch { return {}; }
}

export class BrowserStackProvider implements MobileProvider {
  readonly id   = 'browserstack' as const;
  readonly name = 'BrowserStack';

  async isConfigured(): Promise<boolean> {
    const cfg = loadConfig();
    return !!(cfg.browserstack?.username && cfg.browserstack?.accessKeyEnc);
  }

  async createWebContext(_device: DeviceConfig): Promise<BrowserContext> {
    throw new Error('BrowserStack web grid not yet implemented.');
  }

  async createAppSession(_device: DeviceConfig, _appPath: string): Promise<unknown> {
    const cfg = loadConfig();
    if (!cfg.browserstack?.username || !cfg.browserstack?.accessKeyEnc) {
      throw new Error('BrowserStack credentials not configured. Go to Settings → Mobile Integrations.');
    }
    const _accessKey = decryptCredential(cfg.browserstack.accessKeyEnc!);
    throw new Error('BrowserStack Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> { return []; }
  async teardown(_sessionId: string): Promise<void> {}
}

export const browserStackProvider = new BrowserStackProvider();
