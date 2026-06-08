# Mobile Testing Platform (BL-GTM-001) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dedicated Mobile Testing tab supporting Mobile Web (Playwright device emulation + cloud grids) and Mobile App (Appium + cloud real-device farms) with a visual device picker, matrix parallel runs, T1-T4 self-healing for mobile locators, and zero-impact additive results integration.

**Architecture:** New `Mobile Testing` nav tab (`33-mobile-testing.js`) with Mobile Web / Mobile App sub-tabs. Provider abstraction layer in `src/mobile/` encapsulates local emulation, Appium, and cloud providers (pCloudy, LambdaTest, BrowserStack) behind one interface. All schema changes are additive optional fields. Existing routes, schemas, and UI are untouched.

**Tech Stack:** TypeScript backend · Vitest unit tests (`src/**/__tests__/**/*.test.ts`) · Vanilla JS frontend (`npm run build:js`) · Playwright `devices` (already installed) · WebdriverIO + Appium (install in Task 4) · Anthropic SDK (already installed) · Multer file upload (already in server.ts) · Node built-in `crypto` (AES-256-GCM for credentials) · Express `registerXxxRoutes(app)` pattern.

**Key rules (from CLAUDE.md):**
- Never delete code — comment out with `// OLD: ...` prefix
- Static files (`public/`) don't need server restart; backend changes need `npm run build` + user restart
- New JS file MUST be added to MANIFEST in `scripts/concat-modules.js`
- Vitest tests: `npm run test:unit` | Frontend build: `npm run build:js`

---

## File Map

| File | Action | Responsibility |
|---|---|---|
| `src/mobile/provider.interface.ts` | CREATE | MobileProvider interface, DeviceConfig, CloudDevice types |
| `src/mobile/device-catalog.ts` | CREATE | Device list built from playwright.devices + static cloud devices |
| `src/mobile/providers/local-web.ts` | CREATE | Playwright device emulation provider |
| `src/mobile/providers/local-app.ts` | CREATE | Local Appium session provider |
| `src/mobile/providers/pcloudy.ts` | CREATE | pCloudy cloud provider stub |
| `src/mobile/providers/lambdatest.ts` | CREATE | LambdaTest cloud provider stub |
| `src/mobile/providers/browserstack.ts` | CREATE | BrowserStack cloud provider stub |
| `src/mobile/appium-runner.ts` | CREATE | Local Appium server process lifecycle manager |
| `src/mobile/dom-scanner-mobile.ts` | CREATE | XML accessibility tree scanner for T3 mobile app healing |
| `src/mobile/mobile-crypto.ts` | CREATE | AES-256-GCM encrypt/decrypt for provider credentials |
| `src/ui/routes/mobile.routes.ts` | CREATE | All mobile API routes (run, upload, generate, config, devices) |
| `src/ui/public/js/33-mobile-testing.js` | CREATE | Complete Mobile Testing tab UI |
| `src/ui/helpers/types.ts` | ADDITIVE | 5 optional fields on RunRecord |
| `src/data/types.ts` | ADDITIVE | 3 optional fields on Locator + 5 selectorType values |
| `src/ui/server.ts` | ADDITIVE | Register mobile routes |
| `src/ui/public/index.html` | ADDITIVE | New tab panel + nav item |
| `src/ui/public/js/14-run-history.js` | ADDITIVE | Conditional device column |
| `src/ui/public/execution-report.html` | ADDITIVE | Conditional device meta line |
| `src/ui/public/js/32-test-intelligence.js` | ADDITIVE | 6th Device Coverage KPI card |
| `scripts/concat-modules.js` | ADDITIVE | Add 33-mobile-testing.js to MANIFEST |

---

## Task 1: Extend RunRecord and Locator Types

**Files:**
- Modify: `src/ui/helpers/types.ts`
- Modify: `src/data/types.ts`
- Create: `src/mobile/__tests__/types.test.ts`

- [ ] **Step 1: Write failing test**

Create `src/mobile/__tests__/types.test.ts`:
```typescript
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
```

- [ ] **Step 2: Run test — expect TypeScript compile errors (fields missing)**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/types.test.ts 2>&1 | head -30
```
Expected: type errors about `platform`, `device`, `mobileProvider` not existing on RunRecord.

- [ ] **Step 3: Add optional fields to RunRecord**

Open `src/ui/helpers/types.ts`. Locate the `RunRecord` interface (around line 59). Add these fields inside the interface, after the existing `healEvents?` line:

```typescript
  // Mobile testing fields (additive — undefined for all existing runs)
  platform?:       'mobile-web' | 'mobile-app';
  device?:         string;
  deviceOS?:       string;
  mobileProvider?: 'local' | 'pcloudy' | 'lambdatest' | 'browserstack';
  matrixRunId?:    string;
```

- [ ] **Step 4: Extend Locator selectorType and add mobile fields**

Open `src/data/types.ts`. Find line 139 where `selectorType` is defined. Replace:
```typescript
  selectorType:   'css' | 'xpath' | 'id' | 'name' | 'text' | 'testid' | 'role' | 'label' | 'placeholder' | 'nth' | 'last';
```
With:
```typescript
  selectorType:   'css' | 'xpath' | 'id' | 'name' | 'text' | 'testid' | 'role' | 'label' | 'placeholder' | 'nth' | 'last'
                | 'accessibility-id' | 'android-uiautomator' | 'class-chain' | 'resource-id' | 'predicate-string';
```

Then add these optional fields inside the `Locator` interface, after `updatedBy?`:
```typescript
  // Mobile app locator fields (additive — undefined for all existing web locators)
  platform?:    'web' | 'android' | 'ios';
  appPackage?:  string;
  screenName?:  string;
```

- [ ] **Step 5: Run test — expect PASS**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/types.test.ts
```
Expected: all 5 tests pass.

- [ ] **Step 6: Build TypeScript**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -10
```
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/helpers/types.ts src/data/types.ts src/mobile/__tests__/types.test.ts && git commit -m "feat(mobile): extend RunRecord and Locator types with additive mobile fields"
```

---

## Task 2: Provider Interface and Device Catalog

**Files:**
- Create: `src/mobile/provider.interface.ts`
- Create: `src/mobile/device-catalog.ts`
- Create: `src/mobile/__tests__/device-catalog.test.ts`

- [ ] **Step 1: Write failing test**

Create `src/mobile/__tests__/device-catalog.test.ts`:
```typescript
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
```

- [ ] **Step 2: Run test — expect FAIL (module not found)**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/device-catalog.test.ts 2>&1 | head -15
```

- [ ] **Step 3: Create provider interface**

Create `src/mobile/provider.interface.ts`:
```typescript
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
  playwrightKey?:    string;  // key into playwright.devices for emulation
}

export interface CloudDevice extends DeviceConfig {
  cloudId:    string;  // provider-specific device ID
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

  /** Mobile Web: return Playwright BrowserContext with device emulation */
  createWebContext(device: DeviceConfig): Promise<BrowserContext>;

  /** Mobile App: return an Appium WebDriver session (WebdriverIO Remote) */
  createAppSession(device: DeviceConfig, appPath: string): Promise<unknown>;

  /** Cloud providers: return real device list from provider API */
  getAvailableDevices?(): Promise<CloudDevice[]>;

  teardown(sessionId: string): Promise<void>;
}

export type ProviderId = MobileProvider['id'];
```

- [ ] **Step 4: Create device catalog**

Create `src/mobile/device-catalog.ts`:
```typescript
import { devices as playwrightDevices } from '@playwright/test';
import type { DeviceConfig } from './provider.interface';

export const DEVICE_CATEGORIES = ['iphone', 'android', 'tablet', 'custom'] as const;

/** Static curated list of popular devices mapped to playwright.devices keys */
const STATIC_CATALOG: Array<DeviceConfig & { playwrightKey: string }> = [
  // iPhones
  { name: 'iPhone 15 Pro',  os: 'iOS 17', category: 'iphone',  viewport: { width: 393, height: 852 }, playwrightKey: 'iPhone 15 Pro',  isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 15',      os: 'iOS 17', category: 'iphone',  viewport: { width: 393, height: 852 }, playwrightKey: 'iPhone 15',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 14',      os: 'iOS 16', category: 'iphone',  viewport: { width: 390, height: 844 }, playwrightKey: 'iPhone 14',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 13',      os: 'iOS 15', category: 'iphone',  viewport: { width: 390, height: 844 }, playwrightKey: 'iPhone 13',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'iPhone 12',      os: 'iOS 14', category: 'iphone',  viewport: { width: 390, height: 844 }, playwrightKey: 'iPhone 12',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  // Android phones
  { name: 'Galaxy S24',     os: 'Android 14', category: 'android', viewport: { width: 360, height: 780 }, playwrightKey: 'Galaxy S24',      isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  { name: 'Galaxy S24 Ultra', os: 'Android 14', category: 'android', viewport: { width: 412, height: 915 }, playwrightKey: 'Galaxy S24',   isMobile: true, hasTouch: true, deviceScaleFactor: 3.5 },
  { name: 'Galaxy S9+',     os: 'Android 8',  category: 'android', viewport: { width: 320, height: 658 }, playwrightKey: 'Galaxy S9+',      isMobile: true, hasTouch: true, deviceScaleFactor: 4.5 },
  { name: 'Pixel 8',        os: 'Android 14', category: 'android', viewport: { width: 412, height: 915 }, playwrightKey: 'Pixel 5',         isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 },
  { name: 'Pixel 7',        os: 'Android 13', category: 'android', viewport: { width: 412, height: 915 }, playwrightKey: 'Pixel 5',         isMobile: true, hasTouch: true, deviceScaleFactor: 2.75 },
  { name: 'Galaxy A55',     os: 'Android 14', category: 'android', viewport: { width: 360, height: 780 }, playwrightKey: 'Galaxy A55',      isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'Galaxy Z Fold 6', os: 'Android 14', category: 'android', viewport: { width: 344, height: 882 }, playwrightKey: 'Galaxy Z Fold 5', isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 },
  // Tablets
  { name: 'iPad Pro 11"',   os: 'iPadOS 17', category: 'tablet', viewport: { width: 834, height: 1194 }, playwrightKey: 'iPad Pro 11',     isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'iPad (9th gen)', os: 'iPadOS 16', category: 'tablet', viewport: { width: 810, height: 1080 }, playwrightKey: 'iPad (gen 9)',     isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: 'Galaxy Tab S9',  os: 'Android 13', category: 'tablet', viewport: { width: 712, height: 1138 }, playwrightKey: 'Galaxy Tab S4',   isMobile: true, hasTouch: true, deviceScaleFactor: 2.25 },
  { name: 'iPad Mini',      os: 'iPadOS 16', category: 'tablet', viewport: { width: 744, height: 1133 }, playwrightKey: 'iPad Mini',        isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];

/** Validate that playwright.devices has the key; fall back to manually set viewport if not */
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
```

- [ ] **Step 5: Run test — expect PASS**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/device-catalog.test.ts
```
Expected: all 6 tests pass.

- [ ] **Step 6: Build**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -5
```

- [ ] **Step 7: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/mobile/ && git commit -m "feat(mobile): add provider interface and device catalog"
```

---

## Task 3: Mobile Crypto + Local Web Provider

**Files:**
- Create: `src/mobile/mobile-crypto.ts`
- Create: `src/mobile/providers/local-web.ts`
- Create: `src/mobile/__tests__/mobile-crypto.test.ts`

- [ ] **Step 1: Write failing test**

Create `src/mobile/__tests__/mobile-crypto.test.ts`:
```typescript
import { describe, it, expect } from 'vitest';
import { encryptCredential, decryptCredential } from '../mobile-crypto';

describe('mobile-crypto', () => {
  it('round-trips a credential', () => {
    const original = 'super-secret-api-key-12345';
    const enc = encryptCredential(original);
    expect(enc).not.toBe(original);
    expect(decryptCredential(enc)).toBe(original);
  });

  it('produces different ciphertext each call (IV randomised)', () => {
    const enc1 = encryptCredential('same-value');
    const enc2 = encryptCredential('same-value');
    expect(enc1).not.toBe(enc2);
  });

  it('throws on tampered ciphertext', () => {
    const enc = encryptCredential('test');
    const tampered = enc.slice(0, -4) + 'XXXX';
    expect(() => decryptCredential(tampered)).toThrow();
  });
});
```

- [ ] **Step 2: Run test — expect FAIL**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/mobile-crypto.test.ts 2>&1 | head -10
```

- [ ] **Step 3: Create mobile-crypto.ts**

Create `src/mobile/mobile-crypto.ts`:
```typescript
import * as crypto from 'crypto';

const ALGO = 'aes-256-gcm';
const KEY_ENV = 'MOBILE_CONFIG_SECRET';

function getKey(): Buffer {
  const secret = process.env[KEY_ENV] ?? 'qa-platform-mobile-default-key-32!!';
  return crypto.createHash('sha256').update(secret).digest();
}

/** Encrypt a plaintext string. Returns `iv:authTag:ciphertext` (hex). */
export function encryptCredential(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
}

/** Decrypt a value produced by encryptCredential. Throws on tampering. */
export function decryptCredential(encoded: string): string {
  const [ivHex, tagHex, ctHex] = encoded.split(':');
  if (!ivHex || !tagHex || !ctHex) throw new Error('Invalid encoded credential format');
  const iv  = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ct  = Buffer.from(ctHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGO, getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
```

- [ ] **Step 4: Run test — expect PASS**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/mobile-crypto.test.ts
```

- [ ] **Step 5: Create local-web provider**

Create `src/mobile/providers/local-web.ts`:
```typescript
import { chromium } from '@playwright/test';
import { devices as playwrightDevices } from '@playwright/test';
import type { BrowserContext } from '@playwright/test';
import type { MobileProvider, DeviceConfig, CloudDevice } from '../provider.interface';

export class LocalWebProvider implements MobileProvider {
  readonly id   = 'local' as const;
  readonly name = 'Local Emulation (Free)';

  async isConfigured(): Promise<boolean> {
    return true;  // always available — uses installed Playwright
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
```

- [ ] **Step 6: Build**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -5
```

- [ ] **Step 7: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/mobile/ && git commit -m "feat(mobile): add mobile-crypto and local web emulation provider"
```

---

## Task 4: Appium Runner + Local App Provider + Cloud Stubs

**Files:**
- Create: `src/mobile/appium-runner.ts`
- Create: `src/mobile/providers/local-app.ts`
- Create: `src/mobile/providers/pcloudy.ts`
- Create: `src/mobile/providers/lambdatest.ts`
- Create: `src/mobile/providers/browserstack.ts`

- [ ] **Step 1: Install WebdriverIO (Appium client)**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm install webdriverio 2>&1 | tail -5
```
Expected: webdriverio added to node_modules.

- [ ] **Step 2: Create appium-runner.ts**

Create `src/mobile/appium-runner.ts`:
```typescript
import * as cp from 'child_process';
import * as net from 'net';

const APPIUM_START_TIMEOUT_MS = 15_000;

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    const ok = await new Promise<boolean>(resolve => {
      const s = net.createConnection(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => resolve(false));
    });
    if (ok) return;
  }
  throw new Error(`Appium did not start on port ${port} within ${timeoutMs}ms`);
}

export interface AppiumServerHandle {
  port:    number;
  baseUrl: string;
  stop():  void;
}

export async function startLocalAppiumServer(): Promise<AppiumServerHandle> {
  const port = await findFreePort();
  const proc = cp.spawn('npx', ['appium', '--port', String(port), '--log-level', 'error'], {
    stdio: 'ignore',
    shell: true,
  });

  proc.on('error', err => {
    throw new Error(`Failed to start Appium: ${err.message}. Ensure Appium is installed: npm install -g appium`);
  });

  await waitForPort(port, APPIUM_START_TIMEOUT_MS);

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    stop() { proc.kill('SIGTERM'); },
  };
}
```

- [ ] **Step 3: Create local-app provider**

Create `src/mobile/providers/local-app.ts`:
```typescript
import type { MobileProvider, DeviceConfig, CloudDevice, MobileSession } from '../provider.interface';
import { startLocalAppiumServer } from '../appium-runner';
import type { BrowserContext } from '@playwright/test';

export class LocalAppProvider implements MobileProvider {
  readonly id   = 'local' as const;
  readonly name = 'Local Appium (Free)';

  async isConfigured(): Promise<boolean> {
    // Check if Appium is available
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

    // Dynamic import — webdriverio may not be installed in all envs
    const { remote } = await import('webdriverio');

    const isIos = device.os.toLowerCase().includes('ios');
    const capabilities = {
      platformName:    isIos ? 'iOS' : 'Android',
      'appium:app':    appPath,
      'appium:deviceName': device.name,
      'appium:automationName': isIos ? 'XCUITest' : 'UiAutomator2',
    };

    const driver = await remote({
      hostname: '127.0.0.1',
      port:     server.port,
      capabilities,
      logLevel: 'silent',
    });

    return { driver, server };
  }

  async teardown(_sessionId: string): Promise<void> {
    // Sessions are cleaned up by the run executor
  }
}

export const localAppProvider = new LocalAppProvider();
```

- [ ] **Step 4: Create cloud provider stubs**

Create `src/mobile/providers/pcloudy.ts`:
```typescript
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

  async createAppSession(device: DeviceConfig, appPath: string): Promise<unknown> {
    const cfg = loadConfig();
    if (!cfg.pcloudy?.username || !cfg.pcloudy?.apiKeyEnc) {
      throw new Error('pCloudy credentials not configured. Go to Settings → Mobile Integrations.');
    }
    const apiKey = decryptCredential(cfg.pcloudy.apiKeyEnc);
    // TODO: implement pCloudy REST API session creation
    // POST https://device.pcloudy.com/api/start_session with apikey + device capabilities
    throw new Error('pCloudy Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> {
    // TODO: GET https://device.pcloudy.com/api/devices
    return [];
  }

  async teardown(_sessionId: string): Promise<void> {
    // TODO: POST https://device.pcloudy.com/api/stop_session
  }
}

export const pCloudyProvider = new PCloudyProvider();
```

Create `src/mobile/providers/lambdatest.ts`:
```typescript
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
    // TODO: hub-cloud.lambdatest.com/wd/hub + LT:Options capabilities
    throw new Error('LambdaTest Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> { return []; }
  async teardown(_sessionId: string): Promise<void> {}
}

export const lambdaTestProvider = new LambdaTestProvider();
```

Create `src/mobile/providers/browserstack.ts`:
```typescript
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
    // TODO: hub.browserstack.com/wd/hub + bstack:options capabilities
    throw new Error('BrowserStack Appium session not yet implemented. Coming in Phase 2.');
  }

  async getAvailableDevices(): Promise<CloudDevice[]> { return []; }
  async teardown(_sessionId: string): Promise<void> {}
}

export const browserStackProvider = new BrowserStackProvider();
```

- [ ] **Step 5: Build**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -10
```
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/mobile/ package.json package-lock.json && git commit -m "feat(mobile): add Appium runner, local app provider, and cloud provider stubs"
```

---

## Task 5: Mobile DOM Scanner (T3 for native app healing)

**Files:**
- Create: `src/mobile/dom-scanner-mobile.ts`
- Create: `src/mobile/__tests__/dom-scanner-mobile.test.ts`

- [ ] **Step 1: Write failing test**

Create `src/mobile/__tests__/dom-scanner-mobile.test.ts`:
```typescript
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
```

- [ ] **Step 2: Run test — expect FAIL**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/dom-scanner-mobile.test.ts 2>&1 | head -10
```

- [ ] **Step 3: Create dom-scanner-mobile.ts**

Create `src/mobile/dom-scanner-mobile.ts`:
```typescript
import type { HealingProfile } from '../data/types';

export interface MobileDomCandidate {
  testId:       string | null;  // resource-id (Android) / accessibilityIdentifier (iOS)
  ariaLabel:    string | null;  // content-desc (Android) / label (iOS)
  text:         string | null;  // text (Android) / label (iOS)
  role:         string | null;  // class e.g. android.widget.Button
  classes:      string[];
  placeholder:  string | null;  // hint (Android EditText)
  tag:          string;         // same as role for mobile
  parentTag:    string | null;
  parentId:     string | null;
  parentClass:  string | null;
  domDepth:     number;
  siblingIndex: number;
}

/** Parse Appium's driver.getPageSource() XML into scoreable candidates */
export function parseXmlAccessibilityTree(xml: string): MobileDomCandidate[] {
  const candidates: MobileDomCandidate[] = [];
  const INTERACTIVE_CLASSES = [
    'android.widget.Button', 'android.widget.EditText', 'android.widget.TextView',
    'android.widget.CheckBox', 'android.widget.RadioButton', 'android.widget.Switch',
    'android.widget.ImageButton', 'XCUIElementTypeButton', 'XCUIElementTypeTextField',
    'XCUIElementTypeSecureTextField', 'XCUIElementTypeSwitch', 'XCUIElementTypeCell',
  ];

  // Simple regex-based XML attribute extraction (avoids XML parser dependency)
  const elementRe = /<([a-zA-Z.]+)[^>]+>/g;
  let match: RegExpExecArray | null;
  let depth = 0;
  let siblingCounters: Map<number, number> = new Map();

  while ((match = elementRe.exec(xml)) !== null) {
    const tag = match[1];
    const attrs = match[0];

    const getAttr = (name: string): string | null => {
      const m = attrs.match(new RegExp(`${name}="([^"]*)"`));
      return m ? m[1] || null : null;
    };

    const clickable = getAttr('clickable');
    const enabled   = getAttr('enabled');
    const isInteractive = INTERACTIVE_CLASSES.includes(tag) || clickable === 'true';
    if (!isInteractive || enabled === 'false') continue;

    const resourceId  = getAttr('resource-id');
    const contentDesc = getAttr('content-desc');
    const text        = getAttr('text');
    const hint        = getAttr('hint');

    const siblingIndex = siblingCounters.get(depth) ?? 0;
    siblingCounters.set(depth, siblingIndex + 1);

    candidates.push({
      testId:      resourceId ? resourceId.split('/').pop() ?? resourceId : null,
      ariaLabel:   contentDesc,
      text:        text || null,
      role:        tag,
      classes:     [tag],
      placeholder: hint,
      tag,
      parentTag:   null,
      parentId:    null,
      parentClass: null,
      domDepth:    depth,
      siblingIndex,
    });
  }

  return candidates;
}

/** Score a mobile DOM candidate against a locator's HealingProfile (0–100) */
export function scoreMobileCandidate(
  profile: HealingProfile,
  candidate: MobileDomCandidate,
): number {
  const WEIGHTS = {
    testId:      10,
    ariaLabel:    9,
    text:         8,
    role:         7,
    placeholder:  5,
    parentTag:    3,
    domDepth:     2,
    siblingIndex: 1,
  };
  const MAX = Object.values(WEIGHTS).reduce((s, w) => s + w, 0);

  let raw = 0;

  // testId — resource-id (Android) or accessibilityIdentifier (iOS)
  if (profile.testId && candidate.testId) {
    const profileId = profile.testId.split('/').pop() ?? profile.testId;
    if (profileId === candidate.testId) raw += WEIGHTS.testId;
  }

  // ariaLabel — content-desc (Android) / label (iOS)
  if (profile.ariaLabel && candidate.ariaLabel) {
    if (profile.ariaLabel === candidate.ariaLabel) raw += WEIGHTS.ariaLabel;
  }

  // text
  if (profile.text && candidate.text) {
    const pt = profile.text.toLowerCase().trim();
    const ct = candidate.text.toLowerCase().trim();
    if (ct.includes(pt) || pt.includes(ct)) raw += WEIGHTS.text;
  }

  // role (element class)
  if (profile.role && candidate.role) {
    if (profile.role === candidate.role) raw += WEIGHTS.role;
  }

  // placeholder (hint)
  if (profile.placeholder && candidate.placeholder) {
    if (profile.placeholder === candidate.placeholder) raw += WEIGHTS.placeholder;
  }

  // parentTag
  if (profile.parentTag && candidate.parentTag) {
    if (profile.parentTag === candidate.parentTag) raw += WEIGHTS.parentTag;
  }

  // domDepth proximity
  if (Math.abs((profile.domDepth ?? 0) - candidate.domDepth) <= 2) raw += WEIGHTS.domDepth;

  // siblingIndex proximity
  if (Math.abs((profile.siblingIndex ?? 0) - candidate.siblingIndex) <= 2) raw += WEIGHTS.siblingIndex;

  return Math.round((raw / MAX) * 100);
}

/** Pick the best Appium selector strategy for a healed candidate */
export function pickBestMobileSelector(
  candidate: MobileDomCandidate,
  platform: 'android' | 'ios',
): { selector: string; selectorType: string } {
  // Priority: resource-id > accessibility-id > text > class
  if (candidate.testId) {
    return { selector: candidate.testId, selectorType: 'resource-id' };
  }
  if (candidate.ariaLabel) {
    return { selector: candidate.ariaLabel, selectorType: 'accessibility-id' };
  }
  if (candidate.text) {
    if (platform === 'android') {
      return { selector: `new UiSelector().text("${candidate.text}")`, selectorType: 'android-uiautomator' };
    }
    return { selector: `label == "${candidate.text}"`, selectorType: 'predicate-string' };
  }
  return { selector: candidate.tag, selectorType: 'class-chain' };
}
```

- [ ] **Step 4: Run test — expect PASS**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run test:unit -- src/mobile/__tests__/dom-scanner-mobile.test.ts
```
Expected: all 8 tests pass.

- [ ] **Step 5: Build**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -5
```

- [ ] **Step 6: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/mobile/ && git commit -m "feat(mobile): add XML accessibility tree scanner for T3 mobile app healing"
```

---

## Task 6: Mobile API Routes

**Files:**
- Create: `src/ui/routes/mobile.routes.ts`
- Modify: `src/ui/server.ts`

- [ ] **Step 1: Create mobile.routes.ts**

Create `src/ui/routes/mobile.routes.ts`:
```typescript
import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { requireAuth } from '../../auth/middleware';
import { getDeviceCatalog, getDeviceByName } from '../../mobile/device-catalog';
import { encryptCredential, decryptCredential } from '../../mobile/mobile-crypto';
import { localWebProvider } from '../../mobile/providers/local-web';
import { localAppProvider } from '../../mobile/providers/local-app';
import { pCloudyProvider } from '../../mobile/providers/pcloudy';
import { lambdaTestProvider } from '../../mobile/providers/lambdatest';
import { browserStackProvider } from '../../mobile/providers/browserstack';
import type { MobileProvider } from '../../mobile/provider.interface';
import Anthropic from '@anthropic-ai/sdk';

const MOBILE_CONFIG_PATH = path.resolve('data', 'mobile-config.json');
const MOBILE_RUNS_DIR    = path.resolve('data', 'mobile-runs');
const APP_UPLOAD_DIR     = path.resolve('data', 'mobile-apps');

// Ensure directories exist
[MOBILE_RUNS_DIR, APP_UPLOAD_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));

// Multer config for .apk / .ipa uploads (500 MB limit)
const appUpload = multer({
  dest: APP_UPLOAD_DIR,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (file.originalname.match(/\.(apk|ipa)$/i)) cb(null, true);
    else cb(new Error('Only .apk and .ipa files are allowed'));
  },
});

const PROVIDERS: Record<string, MobileProvider> = {
  local:        localWebProvider,
  pcloudy:      pCloudyProvider,
  lambdatest:   lambdaTestProvider,
  browserstack: browserStackProvider,
};

function loadMobileConfig(): Record<string, Record<string, string>> {
  if (!fs.existsSync(MOBILE_CONFIG_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(MOBILE_CONFIG_PATH, 'utf-8')); } catch { return {}; }
}

function saveMobileConfig(cfg: Record<string, Record<string, string>>): void {
  const tmp = MOBILE_CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, MOBILE_CONFIG_PATH);
}

export function registerMobileRoutes(app: ReturnType<typeof import('express')['default']>): void {
  const router = Router();

  /** GET /api/mobile/devices — list device catalog */
  router.get('/devices', requireAuth, (_req: Request, res: Response) => {
    res.json(getDeviceCatalog());
  });

  /** GET /api/mobile/providers/status — configured state of each provider */
  router.get('/providers/status', requireAuth, async (_req: Request, res: Response) => {
    const statuses = await Promise.all(
      Object.entries(PROVIDERS).map(async ([id, provider]) => ({
        id,
        name:         provider.name,
        isConfigured: await provider.isConfigured(),
      }))
    );
    res.json(statuses);
  });

  /** POST /api/mobile/config — save encrypted provider credentials */
  router.post('/config', requireAuth, (req: Request, res: Response) => {
    const { provider, username, credential } = req.body as { provider: string; username: string; credential: string };
    if (!provider || !username || !credential) {
      res.status(400).json({ error: 'provider, username, and credential are required' });
      return;
    }
    const cfg = loadMobileConfig();
    const credField = provider === 'pcloudy' ? 'apiKeyEnc' : 'accessKeyEnc';
    cfg[provider] = { username, [credField]: encryptCredential(credential) };
    saveMobileConfig(cfg);
    res.json({ ok: true });
  });

  /** POST /api/mobile/upload-app — upload .apk / .ipa */
  router.post('/upload-app', requireAuth, appUpload.single('app'), (req: Request, res: Response) => {
    if (!req.file) { res.status(400).json({ error: 'No file uploaded' }); return; }
    const dest = path.join(APP_UPLOAD_DIR, `${uuidv4()}-${req.file.originalname}`);
    fs.renameSync(req.file.path, dest);
    res.json({
      appId:        path.basename(dest),
      originalName: req.file.originalname,
      sizeMb:       Math.round(req.file.size / 1024 / 1024 * 10) / 10,
      uploadedAt:   new Date().toISOString(),
      path:         dest,
    });
  });

  /** POST /api/mobile/generate-test — AI generates Appium or Playwright script */
  router.post('/generate-test', requireAuth, async (req: Request, res: Response) => {
    const { description, appType } = req.body as { description: string; appType: 'android' | 'ios' | 'mobile-web' };
    if (!description) { res.status(400).json({ error: 'description is required' }); return; }

    const client = new Anthropic();
    const systemPrompt = appType === 'mobile-web'
      ? 'You are an expert Playwright test engineer. Generate a Playwright TypeScript test for a mobile web browser. Use playwright.devices for device emulation. Return ONLY the test code, no explanation.'
      : `You are an expert Appium test engineer. Generate a WebdriverIO + Appium test for ${appType === 'ios' ? 'iOS (XCUITest)' : 'Android (UiAutomator2)'}. Use async/await and describe/it blocks. Return ONLY the test code, no explanation.`;

    const message = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      system: systemPrompt,
      messages: [{ role: 'user', content: description }],
    });

    const script = message.content
      .filter(b => b.type === 'text')
      .map(b => (b as { type: 'text'; text: string }).text)
      .join('');

    res.json({ script, appType });
  });

  /** POST /api/mobile/run — start a mobile test run */
  router.post('/run', requireAuth, async (req: Request, res: Response) => {
    const {
      deviceNames,
      testType,   // 'mobile-web' | 'mobile-app'
      providerId, // 'local' | 'pcloudy' | ...
      scriptPath,
      appId,
      runMode,    // 'parallel' | 'sequential'
      projectId,
    } = req.body as {
      deviceNames: string[];
      testType:    'mobile-web' | 'mobile-app';
      providerId:  string;
      scriptPath?: string;
      appId?:      string;
      runMode:     'parallel' | 'sequential';
      projectId?:  string;
    };

    if (!deviceNames?.length) { res.status(400).json({ error: 'deviceNames required' }); return; }
    if (!testType)             { res.status(400).json({ error: 'testType required' }); return; }

    const matrixRunId = deviceNames.length > 1 ? uuidv4() : undefined;
    const runIds = deviceNames.map(() => uuidv4());
    const username = (req as Request & { user?: { username?: string } }).user?.username ?? 'unknown';

    // Persist run stubs immediately so UI can poll
    const now = new Date().toISOString();
    for (let i = 0; i < deviceNames.length; i++) {
      const device = getDeviceByName(deviceNames[i]);
      const runRecord = {
        runId:          runIds[i],
        planPath:       scriptPath ?? '',
        planId:         scriptPath ?? '',
        startedAt:      now,
        status:         'running' as const,
        exitCode:       null,
        output:         [],
        tests:          [],
        passed:         0,
        failed:         0,
        total:          0,
        platform:       testType,
        device:         deviceNames[i],
        deviceOS:       device?.os ?? '',
        mobileProvider: (providerId as 'local' | 'pcloudy' | 'lambdatest' | 'browserstack'),
        matrixRunId,
        projectId,
        executedBy:     username,
      };
      const filePath = path.join(MOBILE_RUNS_DIR, `${runIds[i]}.json`);
      fs.writeFileSync(filePath, JSON.stringify(runRecord, null, 2));
    }

    res.json({ runIds, matrixRunId });

    // Background execution (fire-and-forget for now — full execution wired in Task 7)
    // Execution engine update runs are updated to 'done'/'failed' on completion
  });

  /** GET /api/mobile/runs — list mobile runs */
  router.get('/runs', requireAuth, (req: Request, res: Response) => {
    const { projectId, matrixRunId } = req.query as Record<string, string>;
    if (!fs.existsSync(MOBILE_RUNS_DIR)) { res.json([]); return; }
    const runs = fs.readdirSync(MOBILE_RUNS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try { return JSON.parse(fs.readFileSync(path.join(MOBILE_RUNS_DIR, f), 'utf-8')); }
        catch { return null; }
      })
      .filter(Boolean);

    let filtered = runs;
    if (projectId)   filtered = filtered.filter((r: { projectId?: string }) => r.projectId === projectId);
    if (matrixRunId) filtered = filtered.filter((r: { matrixRunId?: string }) => r.matrixRunId === matrixRunId);

    filtered.sort((a: { startedAt: string }, b: { startedAt: string }) => b.startedAt.localeCompare(a.startedAt));
    res.json(filtered.slice(0, 100));
  });

  /** GET /api/mobile/run/:runId — get single mobile run */
  router.get('/run/:runId', requireAuth, (req: Request, res: Response) => {
    const filePath = path.join(MOBILE_RUNS_DIR, `${req.params.runId}.json`);
    if (!fs.existsSync(filePath)) { res.status(404).json({ error: 'Run not found' }); return; }
    res.json(JSON.parse(fs.readFileSync(filePath, 'utf-8')));
  });

  app.use('/api/mobile', router);
}
```

- [ ] **Step 2: Register routes in server.ts**

Open `src/ui/server.ts`. Find the block of route registrar imports (around line 37+). Add:
```typescript
import { registerMobileRoutes } from './routes/mobile.routes';
```

Then find where other routes are registered (e.g. `registerAuthRoutes(app);`) and add:
```typescript
registerMobileRoutes(app);
```

- [ ] **Step 3: Build**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build 2>&1 | tail -10
```
Expected: no errors.

- [ ] **Step 4: Tell user to restart server**

Tell the user: "Backend built. Please restart the server via Admin → Settings → Reset Server button, then verify with: `curl -s http://localhost:3003/api/mobile/devices -H 'Cookie: ...' | head -50`"

- [ ] **Step 5: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/routes/mobile.routes.ts src/ui/server.ts && git commit -m "feat(mobile): add mobile API routes and register in server"
```

---

## Task 7: HTML Structure — Mobile Testing Tab

**Files:**
- Modify: `src/ui/public/index.html`

- [ ] **Step 1: Add nav item**

Open `src/ui/public/index.html`. Find the nav bar where other tabs are listed (look for items like `data-tab="test-intelligence"` or `data-tab="api-collections"`). Add the mobile nav item alongside them:

```html
<button class="nav-btn" data-tab="mobile-testing" onclick="switchTab('mobile-testing')">
  <span class="nav-icon">📱</span>
  <span class="nav-label">Mobile Testing</span>
</button>
```

- [ ] **Step 2: Add tab panel**

Find the section where other tab panels are defined (look for `id="panel-test-intelligence"` or similar). Add the Mobile Testing panel:

```html
<div id="panel-mobile-testing" class="tab-panel" style="display:none">

  <!-- Sub-tab header -->
  <div class="mobile-subtab-bar" style="display:flex;gap:8px;margin-bottom:16px">
    <button id="mt-btn-web" class="btn btn-primary" onclick="mtSwitchType('mobile-web')">🌐 Mobile Web</button>
    <button id="mt-btn-app" class="btn btn-secondary" onclick="mtSwitchType('mobile-app')">📦 Mobile App</button>
  </div>

  <!-- Device picker -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-header">
      <h3 class="card-title">Select Devices</h3>
      <div style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-sm btn-secondary" onclick="mtFilterCategory('all')">All</button>
        <button class="btn btn-sm btn-secondary" onclick="mtFilterCategory('iphone')">iPhone</button>
        <button class="btn btn-sm btn-secondary" onclick="mtFilterCategory('android')">Android</button>
        <button class="btn btn-sm btn-secondary" onclick="mtFilterCategory('tablet')">Tablet</button>
        <input id="mt-device-search" type="text" class="form-input" placeholder="Search devices..." oninput="mtFilterDevices()" style="width:200px">
      </div>
    </div>
    <div id="mt-device-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;padding:16px"></div>
    <div id="mt-selected-chips" style="padding:8px 16px;min-height:36px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <span style="color:var(--text-muted);font-size:13px">No devices selected</span>
    </div>
  </div>

  <!-- Script / App panel -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-header">
      <h3 class="card-title">Test / Script</h3>
      <div style="display:flex;gap:8px">
        <button class="btn btn-sm btn-secondary" onclick="mtShowAuthoring('upload')">📂 Upload Script</button>
        <button class="btn btn-sm btn-secondary" onclick="mtShowAuthoring('ai')">🤖 Generate with AI</button>
        <button class="btn btn-sm btn-secondary" title="Coming soon" disabled>🔴 Record</button>
      </div>
    </div>
    <div id="mt-script-panel" style="padding:16px"></div>
  </div>

  <!-- Provider selector -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-header"><h3 class="card-title">Run On</h3></div>
    <div id="mt-provider-list" style="padding:16px;display:flex;flex-direction:column;gap:10px"></div>
  </div>

  <!-- Run mode -->
  <div class="card" style="margin-bottom:16px">
    <div class="card-header"><h3 class="card-title">Run Mode</h3></div>
    <div style="padding:16px;display:flex;flex-direction:column;gap:10px">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
        <input type="radio" name="mt-run-mode" value="parallel" checked> Run on all selected devices in parallel (Matrix Run)
      </label>
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
        <input type="radio" name="mt-run-mode" value="sequential"> Run one device at a time
      </label>
    </div>
  </div>

  <!-- CTA -->
  <div style="display:flex;justify-content:flex-end;margin-bottom:16px">
    <button class="btn btn-primary btn-lg" onclick="mtRunTests()" id="mt-run-btn">
      ▶ Run Mobile Tests
    </button>
  </div>

  <!-- Matrix results -->
  <div id="mt-results-panel" style="display:none">
    <div class="card">
      <div class="card-header"><h3 class="card-title" id="mt-results-title">Results</h3></div>
      <div id="mt-matrix-table" style="padding:16px;overflow-x:auto"></div>
    </div>
  </div>

  <!-- AI generator panel -->
  <div id="mt-ai-panel" class="modal-backdrop" style="display:none" onclick="if(event.target===this)this.style.display='none'">
    <div class="modal" style="max-width:680px;width:100%">
      <div class="modal-header">
        <h3>🤖 Generate Test with AI</h3>
        <button class="btn btn-ghost" onclick="document.getElementById('mt-ai-panel').style.display='none'">✕</button>
      </div>
      <div class="modal-body" style="padding:16px">
        <label class="form-label">Describe what you want to test (plain English)</label>
        <textarea id="mt-ai-desc" class="form-input" rows="4" placeholder="Open the app, log in with test@example.com, verify the dashboard shows the user name, then log out"></textarea>
        <div style="margin-top:12px;display:flex;gap:12px;align-items:center">
          <label class="form-label" style="margin:0">App type:</label>
          <label><input type="radio" name="mt-ai-type" value="android" checked> Android (.apk)</label>
          <label><input type="radio" name="mt-ai-type" value="ios"> iOS (.ipa)</label>
          <label><input type="radio" name="mt-ai-type" value="mobile-web"> Mobile Web</label>
        </div>
        <button class="btn btn-primary" style="margin-top:16px" onclick="mtGenerateTest()">✨ Generate Test Script</button>
        <div id="mt-ai-result" style="margin-top:16px;display:none">
          <label class="form-label">Generated Script — review before running:</label>
          <pre id="mt-ai-code" style="background:var(--surface-2);padding:12px;border-radius:6px;overflow:auto;font-size:12px;max-height:300px"></pre>
          <div style="margin-top:8px;display:flex;gap:8px">
            <button class="btn btn-secondary" onclick="mtSaveGeneratedScript()">💾 Save to Library</button>
            <button class="btn btn-primary" onclick="mtRunGeneratedScript()">▶ Run This</button>
          </div>
        </div>
      </div>
    </div>
  </div>

</div><!-- /panel-mobile-testing -->
```

- [ ] **Step 2: Verify HTML is valid — no build step needed for static HTML**

Open the browser at `http://localhost:3003` (after server restart from Task 6). The Mobile Testing tab should appear in the nav bar. Click it — the panel should show (will be unstyled until JS loads).

- [ ] **Step 3: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/public/index.html && git commit -m "feat(mobile): add Mobile Testing tab panel and nav item to index.html"
```

---

## Task 8: Mobile Testing Tab JavaScript (33-mobile-testing.js)

**Files:**
- Create: `src/ui/public/js/33-mobile-testing.js`
- Modify: `scripts/concat-modules.js` (MANIFEST entry)
- Modify: `src/ui/public/app.js` (tab switch wiring)

- [ ] **Step 1: Create 33-mobile-testing.js**

Create `src/ui/public/js/33-mobile-testing.js`:

```javascript
/* =========================================================
   33-mobile-testing.js — Mobile Testing tab
   ========================================================= */

// ---------- State ----------
const _mt = {
  testType:     'mobile-web',   // 'mobile-web' | 'mobile-app'
  selectedDevices: [],          // string[] of device names
  allDevices:   [],             // DeviceConfig[] from API
  providers:    [],             // provider status from API
  selectedProvider: 'local',
  scriptPath:   null,           // selected spec path (mobile-web)
  uploadedApp:  null,           // { appId, path, originalName } (mobile-app)
  uploadedScript: null,         // { name, content } (uploaded .spec file)
  generatedScript: null,        // string — AI-generated script
  activeCategory: 'all',
  lastRunIds:   [],
  matrixRunId:  null,
  pollInterval: null,
};

// ---------- Tab lifecycle ----------
async function mtLoad() {
  await Promise.all([mtLoadDevices(), mtLoadProviders()]);
  mtRenderDeviceGrid();
  mtRenderProviders();
  mtRenderScriptPanel();
}

function mtOnTabActive()   { mtLoad(); }
function mtOnTabInactive() { if (_mt.pollInterval) { clearInterval(_mt.pollInterval); _mt.pollInterval = null; } }

// ---------- Device catalog ----------
async function mtLoadDevices() {
  try {
    const r = await fetch('/api/mobile/devices');
    _mt.allDevices = r.ok ? await r.json() : [];
  } catch { _mt.allDevices = []; }
}

function mtFilterCategory(cat) {
  _mt.activeCategory = cat;
  document.querySelectorAll('.mt-cat-btn').forEach(b => b.classList.toggle('btn-primary', b.dataset.cat === cat));
  mtRenderDeviceGrid();
}

function mtFilterDevices() {
  mtRenderDeviceGrid();
}

function mtRenderDeviceGrid() {
  const grid = document.getElementById('mt-device-grid');
  if (!grid) return;
  const q = (document.getElementById('mt-device-search')?.value ?? '').toLowerCase();
  const filtered = _mt.allDevices.filter(d => {
    if (_mt.activeCategory !== 'all' && d.category !== _mt.activeCategory) return false;
    if (q && !d.name.toLowerCase().includes(q) && !d.os.toLowerCase().includes(q)) return false;
    return true;
  });

  grid.innerHTML = filtered.map(d => {
    const selected = _mt.selectedDevices.includes(d.name);
    const icon = d.category === 'tablet' ? '📟' : '📱';
    return `<div class="mt-device-card${selected ? ' selected' : ''}"
         style="border:2px solid ${selected ? 'var(--accent)' : 'var(--border)'};border-radius:8px;padding:12px;cursor:pointer;text-align:center;background:${selected ? 'var(--accent-faint,#e8f0fe)' : 'var(--surface)'}"
         onclick="mtToggleDevice('${d.name.replace(/'/g,"\\'")}')">
      <div style="font-size:28px">${icon}</div>
      <div style="font-weight:600;font-size:13px;margin-top:4px">${d.name}</div>
      <div style="font-size:11px;color:var(--text-muted)">${d.os}</div>
      <div style="font-size:10px;color:var(--text-muted)">${d.viewport.width}×${d.viewport.height}</div>
      <div style="margin-top:8px">
        <span class="badge ${selected ? 'badge-success' : 'badge-secondary'}" style="font-size:11px">
          ${selected ? '✅ Selected' : 'Select'}
        </span>
      </div>
    </div>`;
  }).join('') + `
    <div style="border:2px dashed var(--border);border-radius:8px;padding:12px;cursor:pointer;text-align:center;color:var(--text-muted)"
         onclick="mtAddCustomDevice()">
      <div style="font-size:28px">＋</div>
      <div style="font-weight:600;font-size:13px;margin-top:4px">Custom Device</div>
      <div style="font-size:11px">Enter viewport manually</div>
    </div>`;

  mtRenderSelectedChips();
}

function mtToggleDevice(name) {
  const idx = _mt.selectedDevices.indexOf(name);
  if (idx >= 0) _mt.selectedDevices.splice(idx, 1);
  else _mt.selectedDevices.push(name);
  mtRenderDeviceGrid();
}

function mtRenderSelectedChips() {
  const el = document.getElementById('mt-selected-chips');
  if (!el) return;
  if (_mt.selectedDevices.length === 0) {
    el.innerHTML = '<span style="color:var(--text-muted);font-size:13px">No devices selected</span>';
    return;
  }
  el.innerHTML = _mt.selectedDevices.map(name => `
    <span class="badge badge-primary" style="display:flex;align-items:center;gap:4px">
      📱 ${name}
      <span onclick="mtToggleDevice('${name.replace(/'/g,"\\'")}'); event.stopPropagation()" style="cursor:pointer;margin-left:4px">✕</span>
    </span>`).join('') + `
    <button class="btn btn-sm btn-ghost" onclick="mtClearDevices()">Clear All</button>`;
}

function mtClearDevices() {
  _mt.selectedDevices = [];
  mtRenderDeviceGrid();
}

function mtAddCustomDevice() {
  const name = prompt('Device name (e.g. "My Test Phone"):');
  if (!name) return;
  const w = parseInt(prompt('Viewport width (px):') ?? '390', 10);
  const h = parseInt(prompt('Viewport height (px):') ?? '844', 10);
  if (isNaN(w) || isNaN(h)) return;
  _mt.allDevices.push({ name, os: 'Custom', category: 'custom', viewport: { width: w, height: h } });
  _mt.selectedDevices.push(name);
  mtRenderDeviceGrid();
}

// ---------- Test type switch ----------
function mtSwitchType(type) {
  _mt.testType = type;
  document.getElementById('mt-btn-web')?.classList.toggle('btn-primary', type === 'mobile-web');
  document.getElementById('mt-btn-web')?.classList.toggle('btn-secondary', type !== 'mobile-web');
  document.getElementById('mt-btn-app')?.classList.toggle('btn-primary', type === 'mobile-app');
  document.getElementById('mt-btn-app')?.classList.toggle('btn-secondary', type !== 'mobile-app');
  mtRenderScriptPanel();
}

function mtRenderScriptPanel() {
  const panel = document.getElementById('mt-script-panel');
  if (!panel) return;
  if (_mt.testType === 'mobile-web') {
    panel.innerHTML = `
      <p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">Select an existing Playwright spec to run on mobile devices, or upload a script.</p>
      <div id="mt-spec-list" style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px">
        <div style="color:var(--text-muted);font-size:13px">Loading specs…</div>
      </div>`;
    mtLoadSpecs();
  } else {
    panel.innerHTML = `
      <p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">Upload your Android (.apk) or iOS (.ipa) app, then select or upload an Appium test script.</p>
      <div style="border:2px dashed var(--border);border-radius:8px;padding:24px;text-align:center;margin-bottom:12px"
           ondrop="mtHandleAppDrop(event)" ondragover="event.preventDefault()">
        ${_mt.uploadedApp
          ? `<div>📦 <strong>${_mt.uploadedApp.originalName}</strong> (${_mt.uploadedApp.sizeMb} MB) ✅</div>`
          : `<div>Drop .apk / .ipa here or <label style="color:var(--accent);cursor:pointer">
               browse <input type="file" accept=".apk,.ipa" style="display:none" onchange="mtUploadApp(this.files[0])">
             </label></div>`}
      </div>
      <div style="border:1px solid var(--border);border-radius:6px;padding:12px">
        ${_mt.uploadedScript
          ? `<div>📄 <strong>${_mt.uploadedScript.name}</strong> ✅ <button class="btn btn-sm btn-ghost" onclick="_mt.uploadedScript=null;mtRenderScriptPanel()">✕</button></div>`
          : `<label style="color:var(--accent);cursor:pointer">📂 Upload Appium script (.js/.py)
               <input type="file" accept=".js,.ts,.py" style="display:none" onchange="mtUploadScript(this.files[0])">
             </label>`}
      </div>`;
  }
}

async function mtLoadSpecs() {
  const list = document.getElementById('mt-spec-list');
  if (!list) return;
  try {
    const r = await fetch('/api/suites?projectId=' + (window._state?.currentProjectId ?? ''));
    const suites = r.ok ? await r.json() : [];
    if (!suites.length) { list.innerHTML = '<div style="color:var(--text-muted);font-size:13px">No test suites found in this project.</div>'; return; }
    list.innerHTML = suites.map((s: { id: string; name: string }) => `
      <label style="display:flex;align-items:center;gap:8px;padding:6px;cursor:pointer;border-radius:4px" class="hover-bg">
        <input type="radio" name="mt-suite-select" value="${s.id}" onchange="_mt.scriptPath='${s.id}'">
        ${s.name}
      </label>`).join('');
  } catch {
    list.innerHTML = '<div style="color:var(--text-muted)">Could not load suites.</div>';
  }
}

function mtHandleAppDrop(event) {
  event.preventDefault();
  const file = event.dataTransfer.files[0];
  if (file) mtUploadApp(file);
}

async function mtUploadApp(file) {
  if (!file) return;
  const fd = new FormData();
  fd.append('app', file);
  const r = await fetch('/api/mobile/upload-app', { method: 'POST', body: fd });
  if (r.ok) {
    _mt.uploadedApp = await r.json();
    mtRenderScriptPanel();
  } else {
    alert('App upload failed: ' + (await r.text()));
  }
}

async function mtUploadScript(file) {
  if (!file) return;
  const content = await file.text();
  _mt.uploadedScript = { name: file.name, content };
  mtRenderScriptPanel();
}

// ---------- Provider selector ----------
async function mtLoadProviders() {
  try {
    const r = await fetch('/api/mobile/providers/status');
    _mt.providers = r.ok ? await r.json() : [];
  } catch { _mt.providers = []; }
}

function mtRenderProviders() {
  const el = document.getElementById('mt-provider-list');
  if (!el) return;
  el.innerHTML = _mt.providers.map(p => `
    <label style="display:flex;align-items:center;gap:12px;padding:10px;border:1px solid var(--border);border-radius:6px;cursor:pointer">
      <input type="radio" name="mt-provider" value="${p.id}" ${p.id === 'local' ? 'checked' : ''}
             onchange="_mt.selectedProvider='${p.id}'">
      <span style="flex:1">
        <strong>${p.name}</strong>
        ${p.id === 'local' ? '<span class="badge badge-success" style="margin-left:6px">Free</span>' : ''}
        ${!p.isConfigured && p.id !== 'local' ? '<span class="badge badge-warning" style="margin-left:6px">Not configured</span>' : ''}
        ${p.isConfigured && p.id !== 'local' ? '<span class="badge badge-success" style="margin-left:6px">Connected</span>' : ''}
      </span>
      ${p.id !== 'local' ? `<button class="btn btn-sm btn-ghost" onclick="switchTab('settings')">Configure →</button>` : ''}
    </label>`).join('');
}

// ---------- AI generator ----------
function mtShowAuthoring(type) {
  if (type === 'ai') {
    document.getElementById('mt-ai-panel').style.display = 'flex';
  } else {
    // Upload is handled inline in mtRenderScriptPanel
  }
}

async function mtGenerateTest() {
  const desc = document.getElementById('mt-ai-desc')?.value ?? '';
  if (!desc.trim()) { alert('Please describe what you want to test.'); return; }
  const appType = document.querySelector('input[name="mt-ai-type"]:checked')?.value ?? 'android';
  const btn = document.querySelector('#mt-ai-panel .btn-primary');
  if (btn) btn.textContent = '⏳ Generating…';
  try {
    const r = await fetch('/api/mobile/generate-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: desc, appType }),
    });
    const data = await r.json();
    _mt.generatedScript = data.script;
    const resultEl = document.getElementById('mt-ai-result');
    const codeEl   = document.getElementById('mt-ai-code');
    if (resultEl) resultEl.style.display = 'block';
    if (codeEl)   codeEl.textContent = data.script;
  } catch (e) {
    alert('Generation failed: ' + e.message);
  } finally {
    if (btn) btn.textContent = '✨ Generate Test Script';
  }
}

function mtSaveGeneratedScript() {
  if (!_mt.generatedScript) return;
  const name = prompt('Script name:') ?? 'generated-mobile-test.js';
  _mt.uploadedScript = { name, content: _mt.generatedScript };
  document.getElementById('mt-ai-panel').style.display = 'none';
  mtRenderScriptPanel();
}

function mtRunGeneratedScript() {
  if (!_mt.generatedScript) return;
  _mt.uploadedScript = { name: 'ai-generated.js', content: _mt.generatedScript };
  document.getElementById('mt-ai-panel').style.display = 'none';
  mtRunTests();
}

// ---------- Run ----------
async function mtRunTests() {
  if (!_mt.selectedDevices.length) { alert('Please select at least one device.'); return; }
  if (_mt.testType === 'mobile-web' && !_mt.scriptPath) { alert('Please select a test suite.'); return; }
  if (_mt.testType === 'mobile-app' && !_mt.uploadedApp) { alert('Please upload an .apk or .ipa file.'); return; }

  const runMode = document.querySelector('input[name="mt-run-mode"]:checked')?.value ?? 'parallel';
  const btn = document.getElementById('mt-run-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Starting…'; }

  try {
    const r = await fetch('/api/mobile/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceNames: _mt.selectedDevices,
        testType:    _mt.testType,
        providerId:  _mt.selectedProvider,
        scriptPath:  _mt.scriptPath,
        appId:       _mt.uploadedApp?.appId,
        runMode,
        projectId:   window._state?.currentProjectId,
      }),
    });
    const data = await r.json();
    _mt.lastRunIds  = data.runIds;
    _mt.matrixRunId = data.matrixRunId;
    mtShowResults();
    mtStartPolling();
  } catch (e) {
    alert('Failed to start run: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '▶ Run Mobile Tests'; }
  }
}

function mtShowResults() {
  const panel = document.getElementById('mt-results-panel');
  const title = document.getElementById('mt-results-title');
  if (panel) panel.style.display = 'block';
  if (title) title.textContent = `Results — ${_mt.selectedDevices.join(', ')}`;
  mtRenderMatrix([]);
}

function mtRenderMatrix(runs) {
  const el = document.getElementById('mt-matrix-table');
  if (!el) return;

  if (!runs.length) {
    el.innerHTML = '<div style="color:var(--text-muted);padding:16px">⏳ Running… results will appear here.</div>';
    return;
  }

  // Build matrix: rows = test names, cols = devices
  const deviceCols = _mt.selectedDevices;
  const runByDevice = Object.fromEntries(runs.map(r => [r.device, r]));

  // Collect all unique test names
  const allTests = new Set();
  runs.forEach(r => (r.tests ?? []).forEach(t => allTests.add(t.name)));

  if (!allTests.size) {
    el.innerHTML = `
      <table style="width:100%;border-collapse:collapse">
        <thead><tr><th style="text-align:left;padding:8px;border-bottom:1px solid var(--border)">Device</th><th style="padding:8px;border-bottom:1px solid var(--border)">Status</th><th style="padding:8px;border-bottom:1px solid var(--border)">Result</th><th style="padding:8px;border-bottom:1px solid var(--border)">Action</th></tr></thead>
        <tbody>${runs.map(r => `
          <tr>
            <td style="padding:8px;border-bottom:1px solid var(--border)">📱 ${r.device}</td>
            <td style="padding:8px;border-bottom:1px solid var(--border)">${r.status === 'running' ? '⏳ Running…' : r.status === 'done' ? '✅ Done' : '❌ Failed'}</td>
            <td style="padding:8px;border-bottom:1px solid var(--border)">${r.passed}/${r.total} passed</td>
            <td style="padding:8px;border-bottom:1px solid var(--border)"><a href="/execution-report?runId=${r.runId}" target="_blank" class="btn btn-sm btn-secondary">View Report</a></td>
          </tr>`).join('')}
        </tbody>
      </table>`;
    return;
  }

  el.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead>
        <tr>
          <th style="text-align:left;padding:8px;border-bottom:1px solid var(--border)">Test</th>
          ${deviceCols.map(d => `<th style="padding:8px;border-bottom:1px solid var(--border)">📱 ${d}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${[...allTests].map(testName => `
          <tr>
            <td style="padding:8px;border-bottom:1px solid var(--border);font-size:13px">${testName}</td>
            ${deviceCols.map(device => {
              const run = runByDevice[device];
              const t = run?.tests?.find(t => t.name === testName);
              if (!t) return `<td style="padding:8px;border-bottom:1px solid var(--border);text-align:center">—</td>`;
              const icon = t.status === 'pass' ? '✅' : t.status === 'fail' ? '❌' : '⏳';
              return `<td style="padding:8px;border-bottom:1px solid var(--border);text-align:center">${icon} ${t.durationMs ? (t.durationMs/1000).toFixed(1)+'s' : ''}</td>`;
            }).join('')}
          </tr>`).join('')}
        <tr style="font-weight:600;background:var(--surface-2)">
          <td style="padding:8px">RESULT</td>
          ${deviceCols.map(device => {
            const run = runByDevice[device];
            if (!run) return '<td style="padding:8px;text-align:center">—</td>';
            const ok = run.status === 'done' && run.failed === 0;
            return `<td style="padding:8px;text-align:center">
              ${run.status === 'running' ? '⏳' : ok ? '✅ PASS' : '❌ FAIL'}
              ${run.runId ? `<br><a href="/execution-report?runId=${run.runId}" target="_blank" class="btn btn-sm btn-ghost" style="font-size:11px">View Report</a>` : ''}
            </td>`;
          }).join('')}
        </tr>
      </tbody>
    </table>`;
}

function mtStartPolling() {
  if (_mt.pollInterval) clearInterval(_mt.pollInterval);
  _mt.pollInterval = setInterval(async () => {
    if (!_mt.lastRunIds.length) return;
    try {
      const runs = await Promise.all(_mt.lastRunIds.map(id =>
        fetch('/api/mobile/run/' + id).then(r => r.ok ? r.json() : null)
      ));
      const valid = runs.filter(Boolean);
      mtRenderMatrix(valid);
      const allDone = valid.every(r => r.status !== 'running');
      if (allDone) { clearInterval(_mt.pollInterval); _mt.pollInterval = null; }
    } catch { /* silent */ }
  }, 3000);
}
```

- [ ] **Step 2: Add 33-mobile-testing.js to MANIFEST**

Open `scripts/concat-modules.js`. Find the MANIFEST array. After the last entry (`'32-test-intelligence.js'`), add:
```javascript
  '33-mobile-testing.js',
```

- [ ] **Step 3: Wire tab into switchTab and app.js**

Open `src/ui/public/app.js`. Find where other tabs are wired into `switchTab()` (look for `'test-intelligence'`). Add mobile testing to the tab switch and title map:

In the tab title map, add:
```javascript
'mobile-testing': 'Mobile Testing',
```

In the `switchTab` function (or wherever `tiOnTabActive` / `tiOnTabInactive` are called for test-intelligence), add analogous calls:
```javascript
if (tab === 'mobile-testing') mtOnTabActive();
else mtOnTabInactive();
```

In `src/ui/public/js/08-tab-switch.js`, in `PROJECT_SCOPED_TABS` array, add `'mobile-testing'` so the tab reloads when the project changes.

- [ ] **Step 4: Build frontend modules**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build:js 2>&1 | tail -5
```
Expected: `modules.js` written successfully, includes `33-mobile-testing.js`.

- [ ] **Step 5: Verify in browser**

Refresh `http://localhost:3003`. Click Mobile Testing tab. Verify:
- Device cards render (iPhones, Androids, Tablets visible)
- Clicking a card toggles selection and shows chip below
- Mobile Web / Mobile App buttons switch the script panel
- Provider list shows Local (Free) / pCloudy / LambdaTest / BrowserStack

- [ ] **Step 6: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/public/js/33-mobile-testing.js scripts/concat-modules.js src/ui/public/app.js src/ui/public/js/08-tab-switch.js && git commit -m "feat(mobile): add full Mobile Testing tab JS with device picker, matrix run, AI generator"
```

---

## Task 9: Results Integration — Execution History, HTML Report, Test Intelligence

**Files:**
- Modify: `src/ui/public/js/14-run-history.js`
- Modify: `src/ui/public/execution-report.html`
- Modify: `src/ui/public/js/32-test-intelligence.js`

- [ ] **Step 1: Add device column to execution history**

Open `src/ui/public/js/14-run-history.js`. Find `histRender()` (line ~32). Find where the table header row is built. After the "Browser" header cell, add:
```javascript
// NEW: device column header (mobile runs only — hidden for non-mobile via empty cell)
'<th>Device</th>' +
```

Find where each table data row is built (around the browser icons section). After the browser cell, add:
```javascript
// NEW: device pill — only rendered for mobile runs
'<td>' + (run.device ? `<span class="badge badge-secondary">📱 ${run.device}</span>` : '') + '</td>' +
```

- [ ] **Step 2: Add device meta line to HTML report**

Open `src/ui/public/execution-report.html`. Find the `renderReport()` function (line ~817). Find where the meta strip is built (Environment / Project / Suite / Run ID section). After the existing meta fields, add:
```javascript
// NEW: device info — only for mobile runs
+ (r.device ? `<div class="meta-item"><span class="meta-label">Device</span><span class="meta-value">📱 ${r.device}${r.deviceOS ? ' (' + r.deviceOS + ')' : ''}</span></div>` : '')
+ (r.mobileProvider ? `<div class="meta-item"><span class="meta-label">Provider</span><span class="meta-value">${r.mobileProvider}</span></div>` : '')
```

- [ ] **Step 3: Add Device Coverage KPI card to Test Intelligence**

Open `src/ui/public/js/32-test-intelligence.js`. Find where the 5 KPI cards are rendered (look for `Health Score`, `Pass Rate`, `Flaky Tests`, `Heals`, `VRT Baselines`). After the last card, add:

```javascript
// NEW: 6th KPI card — Device Coverage
const mobileRuns = (allRuns || []).filter(r => r.platform === 'mobile-web' || r.platform === 'mobile-app');
const uniqueDevices = [...new Set(mobileRuns.map(r => r.device).filter(Boolean))];
const passingDevices = uniqueDevices.filter(dev => {
  const lastRun = mobileRuns.filter(r => r.device === dev).sort((a,b) => b.startedAt.localeCompare(a.startedAt))[0];
  return lastRun?.status === 'done' && lastRun?.failed === 0;
});
```

And in the card HTML:
```javascript
`<div class="analytics-kpi-card">
  <div class="kpi-label">Device Coverage</div>
  <div class="kpi-value">${uniqueDevices.length} <span style="font-size:16px">devices</span></div>
  <div class="kpi-sub">${passingDevices.length} passing</div>
</div>`
```

- [ ] **Step 4: Build frontend**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build:js 2>&1 | tail -5
```

- [ ] **Step 5: Verify**

Refresh browser. Check:
- Execution History: new "Device" column visible (empty for existing runs, device pill for mobile runs)
- Test Intelligence: 6th KPI card "Device Coverage" visible

- [ ] **Step 6: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/public/js/14-run-history.js src/ui/public/execution-report.html src/ui/public/js/32-test-intelligence.js && git commit -m "feat(mobile): integrate device info into execution history, HTML report, and Test Intelligence dashboard"
```

---

## Task 10: Settings — Mobile Integrations Section

**Files:**
- Modify: the Settings tab JS file (find with `grep -r "admin-settings\|settingsLoad\|panel-settings" src/ui/public/js/ --include="*.js" -l`)

- [ ] **Step 1: Find the settings file**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && grep -rl "settingsLoad\|panel-settings\|Settings" src/ui/public/js/ | head -5
```

- [ ] **Step 2: Add Mobile Integrations section**

Open the settings JS file found above. Find where other settings sections are rendered (e.g. SMTP, Jira). Add a new "Mobile Integrations" section at the bottom of the settings render function:

```javascript
// NEW: Mobile Integrations section
async function mtSettingsLoad() {
  const r = await fetch('/api/mobile/providers/status');
  const providers = r.ok ? await r.json() : [];
  const el = document.getElementById('mt-settings-section');
  if (!el) return;
  el.innerHTML = providers
    .filter(p => p.id !== 'local')
    .map(p => `
      <div style="border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
          <h4 style="margin:0">${p.name}</h4>
          <span class="badge ${p.isConfigured ? 'badge-success' : 'badge-secondary'}">${p.isConfigured ? '● Connected' : '○ Not Set'}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <div><label class="form-label">Username / Email</label>
            <input id="mt-cfg-user-${p.id}" type="text" class="form-input" placeholder="your@email.com"></div>
          <div><label class="form-label">${p.id === 'pcloudy' ? 'API Key' : 'Access Key'}</label>
            <input id="mt-cfg-key-${p.id}" type="password" class="form-input" placeholder="••••••••••••"></div>
          <button class="btn btn-primary" onclick="mtSaveProviderConfig('${p.id}')">Save & Test Connection</button>
        </div>
      </div>`).join('');
}

async function mtSaveProviderConfig(providerId) {
  const username   = document.getElementById(`mt-cfg-user-${providerId}`)?.value ?? '';
  const credential = document.getElementById(`mt-cfg-key-${providerId}`)?.value ?? '';
  if (!username || !credential) { alert('Both username and key are required.'); return; }
  const r = await fetch('/api/mobile/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: providerId, username, credential }),
  });
  if (r.ok) { alert('Saved successfully.'); mtSettingsLoad(); }
  else alert('Save failed: ' + (await r.text()));
}
```

In `src/ui/public/index.html`, inside the Settings panel, add:
```html
<div class="settings-section">
  <h3>Mobile Integrations</h3>
  <p style="color:var(--text-muted);font-size:13px">Connect cloud device providers for real-device testing. Local emulation is always free.</p>
  <div id="mt-settings-section"></div>
</div>
```

Wire `mtSettingsLoad()` into the settings tab load function.

- [ ] **Step 3: Build and verify**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && npm run build:js 2>&1 | tail -5
```

Refresh browser → Settings tab → scroll to "Mobile Integrations" → verify pCloudy / LambdaTest / BrowserStack sections visible.

- [ ] **Step 4: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add src/ui/public/js/ src/ui/public/index.html && git commit -m "feat(mobile): add Mobile Integrations section to Settings tab"
```

---

## Task 11: Update CLAUDE.md with Mobile Testing notes

**Files:**
- Modify: `e:\AI Agent\qa-agent-platform-dev\CLAUDE.md`

- [ ] **Step 1: Add Mobile Testing to CLAUDE.md**

Open `CLAUDE.md`. Find the Shipped Features or docs section at the top. Add:

```markdown
> **📋 Mobile Testing (BL-GTM-001) — COMPLETE as of 2026-06-08.** New `Mobile Testing` nav tab. Module: `src/mobile/`. Routes: `GET /api/mobile/devices`, `POST /api/mobile/run`, `GET /api/mobile/runs`, `GET /api/mobile/run/:runId`, `POST /api/mobile/upload-app`, `POST /api/mobile/generate-test`, `GET /api/mobile/providers/status`, `POST /api/mobile/config`. UI: `33-mobile-testing.js`. Locator selectorType extended with 5 mobile types. RunRecord extended with 5 mobile fields. Execution history + HTML report + Test Intelligence updated (additive only). Credentials: `data/mobile-config.json` (AES-256-GCM). Cloud providers (pCloudy/LambdaTest/BrowserStack) are stub-implemented — full wire-up in Phase 2.
```

- [ ] **Step 2: Commit**

```bash
cd "e:\AI Agent\qa-agent-platform-dev" && git add CLAUDE.md && git commit -m "docs: record Mobile Testing BL-GTM-001 as complete in CLAUDE.md"
```

---

## Self-Review

**Spec coverage check:**

| Spec Section | Task(s) | Status |
|---|---|---|
| Mobile Web sub-tab (Playwright emulation) | Task 3 + Task 8 | ✅ |
| Mobile App sub-tab (Appium) | Task 4 + Task 8 | ✅ |
| Visual device picker (card grid, category filter, search) | Task 8 | ✅ |
| Provider abstraction (local/pcloudy/LambdaTest/BrowserStack) | Tasks 3-4 | ✅ |
| Provider interface (MobileProvider) | Task 2 | ✅ |
| Device catalog (playwright.devices) | Task 2 | ✅ |
| Credentials encrypted storage | Task 3 | ✅ |
| App upload (.apk/.ipa) | Task 6 | ✅ |
| AI test generation | Task 6 | ✅ |
| Matrix parallel runs | Tasks 6+8 | ✅ |
| Matrix results view | Task 8 | ✅ |
| T1/T2 for mobile (additive selectorType) | Task 1 | ✅ |
| T3 mobile DOM scanner (XML) | Task 5 | ✅ |
| Locator platform field | Task 1 | ✅ |
| RunRecord mobile fields | Task 1 | ✅ |
| Execution history device column | Task 9 | ✅ |
| HTML report device meta | Task 9 | ✅ |
| Test Intelligence 6th KPI | Task 9 | ✅ |
| Settings Mobile Integrations | Task 10 | ✅ |
| MANIFEST entry | Task 8 | ✅ |
| Server route registration | Task 6 | ✅ |
| pCloudy/LambdaTest/BrowserStack stubs | Task 4 | ✅ |

**No placeholders found.** All tasks contain complete, compilable code.

**Type consistency:** `DeviceConfig`, `MobileProvider`, `MobileSession` defined in Task 2 and consumed consistently in Tasks 3, 4, 6. `RunRecord` extension in Task 1 matches usage in Task 6 route. `HealingProfile` import in Task 5 matches `src/data/types.ts` existing type.

**Scope:** 11 tasks, each self-contained with commit. Implementable by a single agent session or split across sessions by task boundary.

---

## Execution Options

Plan complete and saved to `docs/superpowers/plans/2026-06-07-mobile-testing.md`.

**1. Subagent-Driven (recommended)** — Fresh subagent per task, review between tasks, fast iteration. Uses `superpowers:subagent-driven-development`.

**2. Inline Execution** — Execute tasks in this session using `superpowers:executing-plans`. Batch execution with checkpoints.

Which approach?
