import type { MobileProvider, DeviceConfig, CloudDevice } from '../provider.interface';
import type { BrowserContext } from '@playwright/test';
import { decryptCredential } from '../mobile-crypto';
import * as fs from 'fs';
import * as path from 'path';

const CONFIG_PATH = path.resolve('data', 'mobile-config.json');

function loadConfig(): Record<string, { username?: string; apiKeyEnc?: string }> {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); } catch { return {}; }
}

export class PCloudyProvider implements MobileProvider {
  readonly id   = 'pcloudy' as const;
  readonly name = 'pCloudy';

  async isConfigured(): Promise<boolean> {
    const cfg = loadConfig();
    return !!(cfg.pcloudy?.username && cfg.pcloudy?.apiKeyEnc);
  }

  async createWebContext(_device: DeviceConfig): Promise<BrowserContext> {
    throw new Error('pCloudy web grid not yet implemented. Use Local emulation for Mobile Web.');
  }

  async createAppSession(device: DeviceConfig, _appPath: string): Promise<unknown> {
    const cfg = loadConfig();
    if (!cfg.pcloudy?.username || !cfg.pcloudy?.apiKeyEnc) {
      throw new Error('pCloudy credentials not configured. Go to Settings → Mobile Integrations.');
    }
    const _apiKey = decryptCredential(cfg.pcloudy.apiKeyEnc);
    throw new Error('pCloudy Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> { return []; }
  async teardown(_sessionId: string): Promise<void> {}
}

export const pCloudyProvider = new PCloudyProvider();
