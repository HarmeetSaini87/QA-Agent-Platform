# Mobile Testing Platform — Design Spec
**Date:** 2026-06-07  
**Feature:** BL-GTM-001 — Mobile Testing  
**Status:** Approved, ready for implementation planning  

---

## 1. Overview

Add a dedicated **Mobile Testing** tab to the qa-agent-platform-dev (port 3003) that supports:

- **Mobile Web Testing** — run tests against websites as they appear on mobile browsers, using Playwright device emulation locally or a cloud browser grid (pCloudy, LambdaTest, BrowserStack)
- **Mobile App Testing** — upload native Android (.apk) or iOS (.ipa) apps and run Appium-based tests locally or on real-device cloud farms

All existing tabs, routes, schemas, and functionality remain fully intact. Every change is either a new file or an additive optional extension to existing schemas.

---

## 2. Goals

- Non-technical users (managers, manual testers) can run mobile tests without knowing Appium, WebDriver, or device capabilities
- Local execution is free and zero-config — cloud providers are opt-in
- Architecture supports pCloudy, LambdaTest, BrowserStack, and any future WebDriver/CDP-compatible cloud via a plug-in provider interface
- Self-healing (T1/T2/T3/T4) extends naturally to mobile app locators
- Results integrate into existing Execution History, HTML Report, and Test Intelligence Dashboard with zero schema breaking changes

---

## 3. Approach: Unified Mobile Hub (Option A)

One new **Mobile Testing** nav tab. Two sub-tabs: **Mobile Web** and **Mobile App**. Both share a single visual device picker and a single provider abstraction layer.

Rejected alternatives:
- **Option B (Web First)** — deferred App testing would require partial architecture redesign later
- **Option C (Thin Cloud Wrapper)** — locks users into paid cloud, no local/free path

---

## 4. Architecture

```
Mobile Testing Tab (33-mobile-testing.js)
├── Mobile Web sub-tab   → Playwright + playwright.devices + cloud browser grid
└── Mobile App sub-tab   → Appium + .apk/.ipa upload + cloud real-device farm

Provider Abstraction Layer (src/mobile/providers/)
├── local.ts          → playwright.devices (web) / local Appium server (app)
├── pcloudy.ts        → pCloudy REST API + Appium capabilities
├── lambdatest.ts     → LambdaTest grid + tunnel
└── browserstack.ts   → BrowserStack Automate API

Locator Repository (additive extension)
├── Web locators:    unchanged (css, xpath, id, name, text, testid, role…)
└── Mobile locators: new platform field + new selectorType values

T1/T2/T3/T4 Self-Healing
├── Mobile Web:  UNCHANGED — still a browser DOM
└── Mobile App:  new XML accessibility tree scanner (dom-scanner-mobile.ts)
                 same scoring weights, same thresholds, same proposal flow

Results (additive only)
├── Execution History:    +Device column (conditional, mobile runs only)
├── HTML Report:          +Device in meta strip (only when present)
└── Test Intelligence:    +Device Coverage KPI card (6th card)
```

---

## 5. UI Design

### 5.1 Mobile Testing Tab Layout

The tab is divided into five logical panels rendered top-to-bottom:

**Panel 1 — Test Type toggle**
- Two buttons: `🌐 Mobile Web` and `📦 Mobile App`
- Switching type changes the Script panel content (existing specs vs app upload)

**Panel 2 — Visual Device Picker**
- Filter bar: `[iPhone] [Android] [Tablet] [All]` + search box
- Device cards in a responsive grid. Each card shows:
  - Device silhouette icon (📱 phone, 📟 tablet)
  - Device name (e.g. "iPhone 15 Pro")
  - OS label (e.g. "iOS 17" — never an exact build number)
  - Viewport (e.g. "393×852")
  - `[Select]` / `[Selected ✅]` toggle button
- `[+ Custom Device]` card opens a modal to enter viewport, UA, and device scale manually
- Selected devices shown as chips below the grid with a `[Clear All]` button
- Device list sourced from `playwright.devices` descriptors (~80 devices) for Mobile Web; cloud provider device API for cloud runs

**Panel 3 — Test / Script**

*Mobile Web:*
- Three authoring buttons: `[📂 Upload Script]` `[🤖 Generate with AI]` `[🔴 Record]`
- Below: list of existing Playwright spec files from `tests/` — radio select
- Upload: accepts `.spec.ts`, `.spec.js`, `.test.ts`, `.test.js`
- AI Generate: text area for plain-English description → AI generates Playwright spec with mobile context → show for review → `[Save to Library]` or `[Run Directly]`
- Record: Phase II — placeholder button shown, disabled with tooltip "Coming soon"

*Mobile App:*
- Same three authoring buttons
- Upload zone: drag-and-drop or browse for `.apk` / `.ipa` (max 500 MB)
- Below: previously uploaded apps listed with name, size, upload date
- AI Generate: text area → AI generates Appium test script → show for review
- Script Upload: upload existing Appium JS/Python script file
- Record: Phase II

**Panel 4 — Run On (Provider selector)**
- Radio group:
  - `◉ Local (Free — Emulation / Appium)` — always available, default
  - `○ pCloudy [Configure →]` — greyed if not configured; Configure opens Settings → Mobile Integrations
  - `○ LambdaTest [Configure →]`
  - `○ BrowserStack [Configure →]`
- When a cloud provider is selected and configured, a `[Refresh Devices]` button appears to load real device list from that provider's API

**Panel 5 — Run Mode**
- `◉ Run on all selected devices in parallel (Matrix Run)`
- `○ Run one device at a time`
- Primary CTA: `[▶ Run Mobile Tests]`

### 5.2 Matrix Results View

After a matrix run completes, results render as a cross-tab table:

- Rows: individual test cases
- Columns: each selected device
- Cells: status badge (✅ / ❌ / ⚠️) + duration
- Footer row per device: overall result + `[View Report]` + `[Heal]` (if failures present)
- `[View Report]` opens the existing `execution-report.html` for that device's run — no new report page needed

### 5.3 AI Test Generator Panel

- Plain-English text area: "Describe what you want to test"
- App type selector: `Android (.apk)` / `iOS (.ipa)` / `Mobile Web`
- `[✨ Generate Test Script]` → calls `/api/mobile/generate-test`
- Generated script shown in read-only code block with syntax highlight
- Actions: `[✏ Edit]` `[💾 Save to Library]` `[▶ Run This]`

### 5.4 UX Differentiators vs Competitors

| Competitor pattern | Our approach |
|---|---|
| 3-tier dropdown (OS → Manufacturer → Model) | Visual device cards, category filter tabs |
| Exact OS build numbers (e.g. "17.4.1 build 21E236") | Plain labels: "iOS 17", "Android 14" |
| Cloud mandatory, local not supported | Local (Free) is default, cloud is opt-in |
| Parallel testing buried in settings / paid tier | Matrix Run is a prominent toggle, same tier |
| Script upload only | Upload + AI Generate + Record (Phase II) |

---

## 6. Provider Abstraction

### 6.1 Interface (`src/mobile/provider.interface.ts`)

```typescript
interface MobileProvider {
  id:   'local' | 'pcloudy' | 'lambdatest' | 'browserstack';
  name: string;

  isConfigured(): Promise<boolean>;
  createWebContext(device: DeviceConfig): Promise<BrowserContext>;
  createAppSession(device: DeviceConfig, appPath: string): Promise<AppiumDriver>;
  getAvailableDevices?(): Promise<CloudDevice[]>;
  teardown(sessionId: string): Promise<void>;
}

interface DeviceConfig {
  name:             string;        // e.g. "iPhone 15 Pro"
  os:               string;        // e.g. "iOS 17"
  viewport?:        { width: number; height: number };
  userAgent?:       string;
  deviceScaleFactor?: number;
  isMobile?:        boolean;
  hasTouch?:        boolean;
  playwrightKey?:   string;        // key into playwright.devices
}
```

### 6.2 Local Provider

- Mobile Web: `playwright.devices[config.playwrightKey]` spread into `browser.newContext()`
- Mobile App: spawn Appium server as child process on a free port; connect WebDriver client; tear down after run

### 6.3 Cloud Providers (pCloudy, LambdaTest, BrowserStack)

- Mobile Web: Playwright remote browser via provider's CDP endpoint
- Mobile App: Appium remote session via provider's hub URL + capabilities built from `DeviceConfig`
- Credentials read from `data/mobile-config.json` (AES-256-GCM encrypted, same pattern as `data/jira-config.json`)

### 6.4 Credentials Storage

File: `data/mobile-config.json`

```json
{
  "pcloudy":      { "username": "...", "apiKeyEnc": "..." },
  "lambdatest":   { "username": "...", "accessKeyEnc": "..." },
  "browserstack": { "username": "...", "accessKeyEnc": "..." }
}
```

Written atomically (write to `.tmp` → rename). Never modified directly — only via `/api/mobile/config` endpoint.

---

## 7. Locator & Self-Healing Integration

### 7.1 Schema Extensions (additive only)

**`src/data/types.ts` — Locator interface:**

```typescript
// New optional fields only:
platform?:    'web' | 'android' | 'ios';   // undefined treated as 'web'
appPackage?:  string;                        // e.g. "com.myapp.android"
screenName?:  string;                        // replaces pageModule for app screens
```

**`selectorType` union — new values added:**

```
accessibility-id | android-uiautomator | class-chain | resource-id | predicate-string
```

UI labels (non-technical):
- `accessibility-id` → "Accessibility ID (cross-platform)"
- `android-uiautomator` → "Android Element ID"
- `class-chain` → "iOS Element Chain"
- `resource-id` → "Android Resource ID"
- `predicate-string` → "iOS Predicate"

### 7.2 T1/T2/T3/T4 for Mobile

**Mobile Web:** Zero changes — Playwright browser context, existing healing code runs as-is.

**Mobile App:**

- **T1:** `driver.$(selector)` with primary Appium selector
- **T2:** `alternatives[]` sorted by confidence; try each with Appium; first found wins
- **T3:** New `dom-scanner-mobile.ts` — calls `driver.getPageSource()` to get XML accessibility tree, parses it, scores candidates using the same 9-attribute weighted scoring system with mobile-mapped attributes:

| Web attribute | Mobile App equivalent |
|---|---|
| testId | resource-id (Android) / accessibilityIdentifier (iOS) |
| ariaLabel | content-desc (Android) / label (iOS) |
| text | text (Android) / label (iOS) |
| role | class (e.g. android.widget.Button) |
| id | resource-id (static IDs only) |
| placeholder | hint (Android EditText) |
| parentTag | parent class in XML tree |
| domDepth | XML tree depth |
| siblingIndex | sibling position in XML |

Same thresholds: score ≥ 75 → auto-apply (T3), score 50–74 → pending-review (T4).

- **T4:** Same `HealingProposal` schema, same approval UI — Appium selector types render in old→new diff

### 7.3 Locator Repository UI Extension

Platform filter added above the existing locator table: `[All Platforms] [🌐 Web] [🤖 Android] [🍎 iOS]`

Stability badges unchanged. A locator can have three platform variants (web, android, ios) managed and healed independently.

---

## 8. API Routes (`src/ui/routes/mobile.routes.ts`)

| Method | Path | Description |
|---|---|---|
| POST | `/api/mobile/run` | Start a mobile test run (web or app) |
| GET | `/api/mobile/runs` | List mobile runs (feeds existing execution history) |
| GET | `/api/mobile/run/:runId` | Get single mobile run result |
| GET | `/api/mobile/devices` | List available devices for selected provider |
| POST | `/api/mobile/upload-app` | Upload .apk / .ipa (multipart, max 500 MB) |
| POST | `/api/mobile/generate-test` | AI test generation from plain-English description |
| GET | `/api/mobile/providers/status` | Which providers are configured + ADB/SDK status |
| POST | `/api/mobile/config` | Save provider credentials (encrypted) |

All routes use existing `requireAuth` middleware. Registered in `src/ui/server.ts` alongside existing routes.

---

## 9. Results Integration

### 9.1 RunRecord Extensions (additive, `src/ui/helpers/types.ts`)

```typescript
platform?:       'mobile-web' | 'mobile-app';
device?:         string;     // "iPhone 15 Pro"
deviceOS?:       string;     // "iOS 17"
mobileProvider?: 'local' | 'pcloudy' | 'lambdatest' | 'browserstack';
matrixRunId?:    string;     // links parallel device runs of same matrix run
```

### 9.2 Execution History (`14-run-history.js`)

- New "Device" column rendered conditionally — appears only when `run.platform` is set
- Existing runs (no `platform` field) show nothing in this column
- Device shown as pill: `📱 iPhone 15 Pro`

### 9.3 HTML Report (`execution-report.html`)

- Device info line added to meta strip only when `run.device` is present
- Format: `Device: 📱 iPhone 15 Pro (iOS 17)  |  Provider: Local`

### 9.4 Test Intelligence Dashboard (`32-test-intelligence.js`)

- Sixth KPI card: **Device Coverage**
- Shows: number of unique devices tested this week + pass/fail ratio across devices
- Feeds from `/api/mobile/runs` filtered to last 7 days

---

## 10. Settings Integration

New **"Mobile Integrations"** section added inside the existing Settings tab. Shows connection status for each provider (configured / not set) and ADB/SDK environment status for local Appium.

Credentials managed via `/api/mobile/config` using the same AES-256-GCM encryption pattern as Jira config. Raw keys never returned to the UI after saving.

---

## 11. New Files

| File | Purpose |
|---|---|
| `src/ui/public/js/33-mobile-testing.js` | Mobile Testing tab UI (add to MANIFEST) |
| `src/mobile/provider.interface.ts` | MobileProvider interface + DeviceConfig type |
| `src/mobile/providers/local.ts` | Local emulation + Appium runner |
| `src/mobile/providers/pcloudy.ts` | pCloudy connector |
| `src/mobile/providers/lambdatest.ts` | LambdaTest connector |
| `src/mobile/providers/browserstack.ts` | BrowserStack connector |
| `src/mobile/appium-runner.ts` | Local Appium process lifecycle manager |
| `src/mobile/dom-scanner-mobile.ts` | XML accessibility tree scanner for T3 healing |
| `src/ui/routes/mobile.routes.ts` | All mobile API routes |

## 12. Existing Files — Additive Changes Only

| File | Change | Breaking Risk |
|---|---|---|
| `src/ui/helpers/types.ts` | 4 optional fields on RunRecord | Zero |
| `src/data/types.ts` | Optional fields on Locator + 5 selectorType values | Zero |
| `src/ui/public/js/14-run-history.js` | Conditional device column | Zero |
| `src/ui/public/execution-report.html` | Conditional device meta line | Zero |
| `src/ui/public/js/32-test-intelligence.js` | 6th KPI card | Zero |
| `src/ui/public/index.html` | New tab panel + nav item | Zero |
| `src/ui/server.ts` | Register mobile.routes.ts | Zero |
| `scripts/concat-modules.js` | Add 33-mobile-testing.js to MANIFEST | Zero |

---

## 13. Out of Scope (Phase II)

- Visual Recorder for mobile (requires device screen streaming to browser)
- iOS local execution (requires macOS + Xcode; current server is Windows)
- Matrix run comparison analytics (trend of device coverage over time)
- App performance profiling (CPU/memory during Appium runs)

---

## 14. Open Questions Resolved

| Question | Decision |
|---|---|
| Which run dialog? | New dedicated Mobile Testing tab (Option C) |
| Execution backend for first release? | Local emulation (free) + provider abstraction for cloud plug-in |
| pCloudy / other cloud grids | Provider interface supports pCloudy, LambdaTest, BrowserStack, and any future provider |
| Mobile web vs native app? | Both — two sub-tabs under one Mobile Testing tab |
| Test authoring? | All three: Script Upload + AI Generate + Record (recorder Phase II) |
| Parallel execution? | Matrix Run (multi-device parallel) from day one |
| Results integration? | Dedicated mobile results view (matrix table) + rollup into Test Intelligence KPI card |
