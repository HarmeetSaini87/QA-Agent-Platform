// src/d365/contracts.ts

export interface D365Config {
  tenantId: string;
  clientId: string;
  clientSecretEnc: string; // AES-256-GCM encrypted — same format as mobile-config.json
  resourceUrl: string;     // e.g. https://yourorg.crm.dynamics.com
  apiVersion: string;      // e.g. 9.2
}

export interface D365TokenCache {
  accessToken: string;
  expiresAt: number; // Unix ms
}

export interface D365LocatorHint {
  name: string;            // human label e.g. "Account Name field"
  primary: string;         // preferred Playwright locator expression
  fallbacks: string[];     // alternatives in priority order
  selectorType: 'css' | 'xpath' | 'role' | 'label';
  entityName?: string;     // e.g. "account", "lead"
  context?: string;        // e.g. "ribbon", "form", "subgrid"
}

export interface DataVerseListResult<T = Record<string, unknown>> {
  value: T[];
  '@odata.context': string;
  '@odata.nextLink'?: string;
}

export interface D365RunPayload {
  // orgUrl is reserved for future multi-org support; client uses config.resourceUrl
  orgUrl?: string;
  entity: string;
  filter?: string;
  select?: string;
  top?: number;
}

export interface D365RunResult {
  ok: boolean;
  status: number;
  data?: DataVerseListResult | Record<string, unknown>; // list returns DataVerseListResult; create returns single object
  error?: string;
  durationMs: number;
}
