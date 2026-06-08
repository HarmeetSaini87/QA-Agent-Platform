import type { MobileProvider, DeviceConfig } from '../provider.interface';
import { startLocalAppiumServer } from '../appium-runner';
import type { BrowserContext } from '@playwright/test';

export class LocalAppProvider implements MobileProvider {
  readonly id   = 'local' as const;
  readonly name = 'Local Appium (Free)';

  async isConfigured(): Promise<boolean> {
    return new Promise(resolve => {
      const { exec } = require('child_process');
      exec('npx appium --version', (err: Error | null) => resolve(!err));
    });
  }

  async createWebContext(_device: DeviceConfig): Promise<BrowserContext> {
    throw new Error('LocalAppProvider does not support web contexts. Use LocalWebProvider.');
  }

  async createAppSession(device: DeviceConfig, appPath: string): Promise<unknown> {
    const server = await startLocalAppiumServer();
    const { remote } = await import('webdriverio');
    const isIos = device.os.toLowerCase().includes('ios');
    const capabilities = {
      platformName:            isIos ? 'iOS' : 'Android',
      'appium:app':            appPath,
      'appium:deviceName':     device.name,
      'appium:automationName': isIos ? 'XCUITest' : 'UiAutomator2',
    };
    const driver = await remote({
      hostname:     '127.0.0.1',
      port:         server.port,
      capabilities,
      logLevel:     'silent',
    });
    return { driver, server };
  }

  async teardown(_sessionId: string): Promise<void> {}
}

export const localAppProvider = new LocalAppProvider();
