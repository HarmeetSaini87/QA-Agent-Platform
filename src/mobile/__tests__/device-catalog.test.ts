import { describe, it, expect } from 'vitest';
import { getDeviceCatalog, getDeviceByName, DEVICE_CATEGORIES } from '../device-catalog';

describe('getDeviceCatalog', () => {
  it('returns at least 20 devices', () => {
    const devices = getDeviceCatalog();
    expect(devices.length).toBeGreaterThanOrEqual(20);
  });

  it('each device has required fields', () => {
    const devices = getDeviceCatalog();
    for (const d of devices) {
      expect(d.name).toBeTruthy();
      expect(d.os).toBeTruthy();
      expect(d.category).toMatch(/^(iphone|android|tablet|custom)$/);
      expect(typeof d.viewport.width).toBe('number');
      expect(typeof d.viewport.height).toBe('number');
    }
  });

  it('includes iPhone 15 Pro', () => {
    const devices = getDeviceCatalog();
    const iphone = devices.find(d => d.name === 'iPhone 15 Pro');
    expect(iphone).toBeDefined();
    expect(iphone!.os).toContain('iOS');
    expect(iphone!.category).toBe('iphone');
  });

  it('includes Galaxy S24', () => {
    const devices = getDeviceCatalog();
    const galaxy = devices.find(d => d.name.includes('Galaxy S24'));
    expect(galaxy).toBeDefined();
    expect(galaxy!.category).toBe('android');
  });
});

describe('getDeviceByName', () => {
  it('returns device for known name', () => {
    const d = getDeviceByName('iPhone 15 Pro');
    expect(d).toBeDefined();
    expect(d!.playwrightKey).toBeTruthy();
  });

  it('returns undefined for unknown name', () => {
    expect(getDeviceByName('Nonexistent Device 9000')).toBeUndefined();
  });
});

describe('DEVICE_CATEGORIES', () => {
  it('has all four categories', () => {
    expect(DEVICE_CATEGORIES).toEqual(['iphone', 'android', 'tablet', 'custom']);
  });
});
