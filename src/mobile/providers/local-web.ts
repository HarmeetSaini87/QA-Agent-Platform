import { chromium, devices as playwrightDevices } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import type { MobileProvider, DeviceConfig, CloudDevice } from '../provider.interface';

export class LocalWebProvider implements MobileProvider {
  readonly id   = 'local' as const;
  readonly name = 'Local Emulation (Free)';

  async isConfigured(): Promise<boolean> {
    return true;
  }

  async createWebContext(device: DeviceConfig): Promise<BrowserContext> {
    const browser = await chromium.launch({ headless: true });
    const pwDevice = device.playwrightKey ? playwrightDevices[device.playwrightKey] : null;

    const contextOptions = pwDevice
      ? { ...pwDevice }
      : {
          viewport:          device.viewport,
          userAgent:         device.userAgent,
          deviceScaleFactor: device.deviceScaleFactor ?? 1,
          isMobile:          device.isMobile ?? true,
          hasTouch:          device.hasTouch ?? true,
        };

    return browser.newContext(contextOptions);
  }

  async createAppSession(_device: DeviceConfig, _appPath: string): Promise<unknown> {
    throw new Error('LocalWebProvider does not support app sessions. Use LocalAppProvider.');
  }

  async teardown(_sessionId: string): Promise<void> {
    // Browser contexts are closed by the caller after the run completes
  }
}

export const localWebProvider = new LocalWebProvider();
