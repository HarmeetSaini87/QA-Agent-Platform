import type { BrowserContext } from '@playwright/test';

export interface DeviceConfig {
  name:              string;
  os:                string;
  category:          'iphone' | 'android' | 'tablet' | 'custom';
  viewport:          { width: number; height: number };
  userAgent?:        string;
  deviceScaleFactor?: number;
  isMobile?:         boolean;
  hasTouch?:         boolean;
  playwrightKey?:    string;
}

export interface CloudDevice extends DeviceConfig {
  cloudId:    string;
  osVersion:  string;
  provider:   'pcloudy' | 'lambdatest' | 'browserstack';
}

export interface MobileSession {
  sessionId:  string;
  provider:   string;
  device:     DeviceConfig;
  teardown(): Promise<void>;
}

export interface MobileProvider {
  readonly id:   'local' | 'pcloudy' | 'lambdatest' | 'browserstack';
  readonly name: string;

  isConfigured(): Promise<boolean>;
  createWebContext(device: DeviceConfig): Promise<BrowserContext>;
  createAppSession(device: DeviceConfig, appPath: string): Promise<unknown>;
  getAvailableDevices?(): Promise<CloudDevice[]>;
  teardown(sessionId: string): Promise<void>;
}

export type ProviderId = MobileProvider['id'];
