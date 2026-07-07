import { defineConfig, devices } from '@playwright/test';
import * as dotenv from 'dotenv';

dotenv.config();

const isCI = !!process.env.CI; // Set to 'true' automatically in Azure DevOps

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,       // Sequential — MUST stay false (see CLAUDE.md § workers regression)
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  workers: isCI ? 2 : 1,      // Local=1 worker (sequential) — MUST stay 1 (see CLAUDE.md § workers regression)
  timeout: Number(process.env.DEFAULT_TIMEOUT) || 30000,

  reporter: [
    ['list'],
    ['html',  { outputFolder: 'playwright-report', open: 'never' }],
    ['json',  { outputFile: 'results/playwright-results.json' }],
    ['junit', { outputFile: 'results/junit-results.xml' }],
  ],

  use: {
    baseURL: process.env.APP_BASE_URL,
    ignoreHTTPSErrors: true,
    headless: isCI ? true : process.env.HEADLESS === 'true',
    screenshot: (process.env.SCREENSHOT_MODE as 'on' | 'only-on-failure' | 'off') || 'on',
    // Artifacts back ON (proven NOT the cause — with them OFF the run STILL hung 60s in browser
    // teardown). Trace stays lightweight (snapshots off) for fast finalization.
    video: 'on',
    trace: {
      mode: (process.env.PLAYWRIGHT_TRACE as 'on' | 'retain-on-failure' | 'off') || 'on',
      snapshots: false,
      screenshots: true,
      sources: false,
    },
    // ROOT CAUSE: the hang is Playwright's browser CLOSE (confirmed: artifacts off, still 60s).
    // On some headless Windows-server setups the Chromium GPU/helper process stalls on close, so
    // browser.close() never returns → false "Test timeout" after all steps pass. These flags
    // remove that GPU/helper process so close returns instantly. Harmless where not needed.
    launchOptions: { args: ['--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'] },
    slowMo: isCI ? 0 : 300,
    actionTimeout: 15000,
    navigationTimeout: 30000,
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],

  // PW_OUTPUT_DIR is injected per-run by the server (test-results/<runId>).
  // This isolates each run's artifacts so they are never wiped by a subsequent run.
  outputDir: process.env.PW_OUTPUT_DIR || 'test-results',
});
