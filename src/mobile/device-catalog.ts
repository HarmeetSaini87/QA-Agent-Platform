import { devices as playwrightDevices } from '@playwright/test';
import type { DeviceConfig } from './provider.interface';

export const DEVICE_CATEGORIES = ['iphone', 'android', 'tablet', 'custom'] as const;

const STATIC_CATALOG: Array<DeviceConfig & { playwrightKey: string }> = [
  // iPhones
  { name: 'iPhone 15 Pro',     os: 'iOS 17',     category: 'iphone',  viewport: { width: 393, height: 852  }, playwrightKey: 'iPhone 15 Pro',  isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 15',         os: 'iOS 17',     category: 'iphone',  viewport: { width: 393, height: 852  }, playwrightKey: 'iPhone 15',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 14',         os: 'iOS 16',     category: 'iphone',  viewport: { width: 390, height: 844  }, playwrightKey: 'iPhone 14',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 14 Pro',     os: 'iOS 16',     category: 'iphone',  viewport: { width: 393, height: 852  }, playwrightKey: 'iPhone 14 Pro',  isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 13',         os: 'iOS 15',     category: 'iphone',  viewport: { width: 390, height: 844  }, playwrightKey: 'iPhone 13',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 13 Pro',     os: 'iOS 15',     category: 'iphone',  viewport: { width: 390, height: 844  }, playwrightKey: 'iPhone 13 Pro',  isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 12',         os: 'iOS 14',     category: 'iphone',  viewport: { width: 390, height: 844  }, playwrightKey: 'iPhone 12',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone SE (3rd gen)', os: 'iOS 15',   category: 'iphone',  viewport: { width: 375, height: 667  }, playwrightKey: 'iPhone SE (3rd gen)', isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  // Android phones
  { name: 'Galaxy S24',        os: 'Android 14', category: 'android', viewport: { width: 360, height: 780  }, playwrightKey: 'Galaxy S24',     isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'Galaxy S24 Ultra',  os: 'Android 14', category: 'android', viewport: { width: 412, height: 915  }, playwrightKey: 'Galaxy S24',     isMobile: true, hasTouch: true, deviceScaleFactor: 3.5 },
  { name: 'Galaxy S9+',        os: 'Android 8',  category: 'android', viewport: { width: 320, height: 658  }, playwrightKey: 'Galaxy S9+',     isMobile: true, hasTouch: true, deviceScaleFactor: 4.5 },
  { name: 'Pixel 7',           os: 'Android 13', category: 'android', viewport: { width: 412, height: 915  }, playwrightKey: 'Pixel 7',        isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 },
  { name: 'Pixel 5',           os: 'Android 11', category: 'android', viewport: { width: 393, height: 851  }, playwrightKey: 'Pixel 5',        isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 },
  { name: 'Galaxy A55',        os: 'Android 14', category: 'android', viewport: { width: 360, height: 780  }, playwrightKey: 'Galaxy A55',     isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  // NOTE: Galaxy Z Fold 5 has no Playwright key; falling back to Galaxy S24 viewport data
  { name: 'Galaxy Z Fold 6',   os: 'Android 14', category: 'android', viewport: { width: 344, height: 882  }, playwrightKey: 'Galaxy S24',     isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 },
  // Tablets
  { name: 'iPad Pro 11"',      os: 'iPadOS 17',  category: 'tablet',  viewport: { width: 834, height: 1194 }, playwrightKey: 'iPad Pro 11',    isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  // NOTE: iPad (gen 9) has no Playwright key; using iPad (gen 7) as closest match
  { name: 'iPad (9th gen)',    os: 'iPadOS 16',  category: 'tablet',  viewport: { width: 810, height: 1080 }, playwrightKey: 'iPad (gen 7)',   isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'Galaxy Tab S9',     os: 'Android 13', category: 'tablet',  viewport: { width: 712, height: 1138 }, playwrightKey: 'Galaxy Tab S9',  isMobile: true, hasTouch: true, deviceScaleFactor: 2.25 },
  { name: 'iPad Mini',         os: 'iPadOS 16',  category: 'tablet',  viewport: { width: 744, height: 1133 }, playwrightKey: 'iPad Mini',      isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'Galaxy Tab S4',     os: 'Android 10', category: 'tablet',  viewport: { width: 712, height: 1138 }, playwrightKey: 'Galaxy Tab S4',  isMobile: true, hasTouch: true, deviceScaleFactor: 2.25 },
];

function resolveDevice(d: DeviceConfig & { playwrightKey: string }): DeviceConfig & { playwrightKey: string } {
  const pw = playwrightDevices[d.playwrightKey];
  if (!pw) return d;
  return {
    ...d,
    viewport:          pw.viewport          ?? d.viewport,
    userAgent:         pw.userAgent         ?? d.userAgent,
    deviceScaleFactor: pw.deviceScaleFactor ?? d.deviceScaleFactor,
    isMobile:          pw.isMobile          ?? d.isMobile,
    hasTouch:          pw.hasTouch          ?? d.hasTouch,
  };
}

let _catalog: Array<DeviceConfig & { playwrightKey: string }> | null = null;

export function getDeviceCatalog(): Array<DeviceConfig & { playwrightKey: string }> {
  if (_catalog) return _catalog;
  _catalog = STATIC_CATALOG.map(resolveDevice);
  return _catalog;
}

export function getDeviceByName(name: string): (DeviceConfig & { playwrightKey: string }) | undefined {
  return getDeviceCatalog().find(d => d.name === name);
}
