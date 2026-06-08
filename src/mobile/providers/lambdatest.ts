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

export class LambdaTestProvider implements MobileProvider {
  readonly id   = 'lambdatest' as const;
  readonly name = 'LambdaTest';

  async isConfigured(): Promise<boolean> {
    const cfg = loadConfig();
    return !!(cfg.lambdatest?.username && cfg.lambdatest?.accessKeyEnc);
  }

  async createWebContext(_device: DeviceConfig): Promise<BrowserContext> {
    throw new Error('LambdaTest web grid not yet implemented.');
  }

  async createAppSession(_device: DeviceConfig, _appPath: string): Promise<unknown> {
    const cfg = loadConfig();
    if (!cfg.lambdatest?.username || !cfg.lambdatest?.accessKeyEnc) {
      throw new Error('LambdaTest credentials not configured. Go to Settings → Mobile Integrations.');
    }
    const _accessKey = decryptCredential(cfg.lambdatest.accessKeyEnc!);
    throw new Error('LambdaTest Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> { return []; }
  async teardown(_sessionId: string): Promise<void> {}
}

export const lambdaTestProvider = new LambdaTestProvider();
