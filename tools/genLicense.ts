#!/usr/bin/env npx ts-node
/**
 * genLicense.ts — Vendor CLI to issue QA Agent Platform RSA-signed .lic files
 *
 * ALL tiers now use RSA-signed .lic files. HMAC key generation removed.
 * Private key stays on vendor machine only. Public key is embedded in licenseManager.ts.
 *
 * Usage:
 *   npx tsx tools/genLicense.ts \
 *     --tier STR \
 *     --org ACME001 \
 *     --orgname "Acme Corp" \
 *     --seats 3 \
 *     --instances 1 \
 *     --expiry 202612 \
 *     --machineid <32-char hex from Admin → License> \
 *     --out ./acme-license.lic
 *
 * Tier codes:  STR | TEAM | ENT | EVAL
 * Seats:       1–998; use 999 for unlimited
 * Instances:   1–099; use 999 for unlimited
 * Expiry:      YYYYMM — 7-day grace period applies automatically
 * --enable:    comma-separated FeatureKeys to grant above tier default
 * --disable:   comma-separated FeatureKeys to revoke from tier default
 * --privkey:   path to RSA private key PEM (default: tools/vendor-private.pem)
 */

import * as crypto from 'crypto';
import * as fs     from 'fs';
import * as path   from 'path';
import { calcExpiresAt } from '../src/utils/licenseManager';
import type { LicensePayload, FeatureKey } from '../src/data/types';

// ── Arg parsing ───────────────────────────────────────────────────────────────

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

const tier       = (arg('tier')      ?? '').toUpperCase();
const orgId      = (arg('org')       ?? '').toUpperCase();
const seats      = arg('seats')      ?? '';
const instances  = arg('instances')  ?? '1';
const expiry     = arg('expiry')     ?? '';
const orgName    = arg('orgname')    ?? orgId;
const machineId  = arg('machineid')  ?? '';
const privKey    = arg('privkey')    ?? path.resolve(__dirname, 'vendor-private.pem');
const outFile    = arg('out')        ?? 'license.lic';
const enableArg  = arg('enable')     ?? '';
const disableArg = arg('disable')    ?? '';
const whiteLabelAppName     = arg('wl-appname') ?? '';
const whiteLabelLogoUrl     = arg('wl-logourl') ?? '';
const whiteLabelPrimaryColor = arg('wl-color')  ?? '';

// ── Validate ──────────────────────────────────────────────────────────────────

const VALID_TIERS  = ['STR', 'TEAM', 'ENT', 'EVAL'];
const seatsNum     = parseInt(seats, 10);
const instancesNum = parseInt(instances, 10);

if (!VALID_TIERS.includes(tier)) {
  console.error('ERROR: --tier must be STR, TEAM, ENT, or EVAL'); process.exit(1);
}
if (!orgId || !/^[A-Z0-9]{3,8}$/.test(orgId)) {
  console.error('ERROR: --org must be 3–8 alphanumeric chars'); process.exit(1);
}
if (!/^\d{6}$/.test(expiry)) {
  console.error('ERROR: --expiry must be YYYYMM (e.g. 202612)'); process.exit(1);
}
if (isNaN(seatsNum) || seatsNum < 1 || seatsNum > 999) {
  console.error('ERROR: --seats must be 1–999 (999 = unlimited)'); process.exit(1);
}
if (isNaN(instancesNum) || instancesNum < 1 || instancesNum > 999) {
  console.error('ERROR: --instances must be 1–999 (999 = unlimited)'); process.exit(1);
}
if (tier === 'EVAL') {
  const expiryDate = new Date(Date.UTC(parseInt(expiry.slice(0,4),10), parseInt(expiry.slice(4,6),10), 0));
  const maxAllowed = new Date();
  maxAllowed.setUTCDate(maxAllowed.getUTCDate() + 30);
  if (expiryDate > maxAllowed) {
    console.error('ERROR: EVAL keys cannot exceed 30 days from today'); process.exit(1);
  }
}
if (machineId && !/^[a-f0-9]{32}$/i.test(machineId)) {
  console.error('ERROR: --machineid must be a 32-char hex string'); process.exit(1);
}
if (!machineId) {
  console.warn('WARN: --machineid not provided. This .lic will NOT be machine-bound (any machine can activate).');
}
if (!fs.existsSync(privKey)) {
  console.error(`ERROR: Private key not found at ${privKey}`);
  console.error('Run this tool from the qa-agent-platform-dev directory, or pass --privkey <path>');
  process.exit(1);
}

// ── Feature map ───────────────────────────────────────────────────────────────

function featuresForTier(t: string): LicensePayload['features'] {
  switch (t) {
    case 'ENT':  return { recorder: true, debugger: true, scheduler: true, sso: true,  apiAccess: true,  whiteLabel: true,  auditDays: -1, maxProjects: -1 };
    case 'TEAM': return { recorder: true, debugger: true, scheduler: true, sso: true,  apiAccess: false, whiteLabel: false, auditDays: 90, maxProjects: -1 };
    case 'EVAL': return { recorder: true, debugger: true, scheduler: true, sso: false, apiAccess: false, whiteLabel: false, auditDays: 7,  maxProjects: -1 };
    default:     return { recorder: true, debugger: true, scheduler: false, sso: false, apiAccess: false, whiteLabel: false, auditDays: 30, maxProjects: 1  };
  }
}

const tierMap: Record<string, LicensePayload['tier']> = {
  STR: 'starter', TEAM: 'team', ENT: 'enterprise', EVAL: 'trial',
};

const VALID_FEATURE_KEYS: FeatureKey[] = ['recorder', 'debugger', 'scheduler', 'sso', 'apiAccess', 'whiteLabel'];

function parseFeatureList(csv: string): FeatureKey[] {
  if (!csv) return [];
  return csv.split(',').map(s => s.trim()).filter(Boolean).map(s => {
    if (!VALID_FEATURE_KEYS.includes(s as FeatureKey)) {
      console.error(`ERROR: Unknown feature key "${s}". Valid: ${VALID_FEATURE_KEYS.join(', ')}`);
      process.exit(1);
    }
    return s as FeatureKey;
  });
}

const enableList  = parseFeatureList(enableArg);
const disableList = parseFeatureList(disableArg);
const featureOverrides: Partial<Record<FeatureKey, boolean>> = {};
for (const k of enableList)  featureOverrides[k] = true;
for (const k of disableList) featureOverrides[k] = false;

// ── Build payload ─────────────────────────────────────────────────────────────

const payload: LicensePayload = {
  tier:         tierMap[tier],
  orgId,
  orgName,
  seats:        seatsNum     === 999 ? -1 : seatsNum,
  maxInstances: instancesNum === 999 ? -1 : instancesNum,
  expiresAt:    calcExpiresAt(expiry),
  ...(machineId ? { machineId } : {}),
  features:     featuresForTier(tier),
  ...(Object.keys(featureOverrides).length ? { featureOverrides } : {}),
  ...(whiteLabelAppName && tier === 'ENT' ? {
    whiteLabelConfig: {
      appName: whiteLabelAppName,
      ...(whiteLabelLogoUrl      ? { logoUrl:      whiteLabelLogoUrl      } : {}),
      ...(whiteLabelPrimaryColor ? { primaryColor: whiteLabelPrimaryColor } : {}),
    },
  } : {}),
};

// ── Sign and write .lic file ──────────────────────────────────────────────────

const issuedAt  = new Date().toISOString();
const body      = JSON.stringify({ payload, issuedAt });
const sign      = crypto.createSign('RSA-SHA256');
sign.update(body);
const signature = sign.sign(fs.readFileSync(privKey, 'utf-8'), 'hex');
const licFile   = { payload, issuedAt, signature };
const outPath   = path.resolve(outFile);
fs.writeFileSync(outPath, JSON.stringify(licFile, null, 2));

// ── Output summary ────────────────────────────────────────────────────────────

function monthLabel(yyyymm: string): string {
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${months[parseInt(yyyymm.slice(4,6), 10) - 1]} ${yyyymm.slice(0,4)}`;
}

console.log('\n=== QA Agent Platform License (.lic) ===');
console.log(`File:       ${outPath}`);
console.log(`Tier:       ${payload.tier}`);
console.log(`Org:        ${orgName} (${orgId})`);
console.log(`Seats:      ${seatsNum === 999 ? 'Unlimited' : seatsNum}`);
console.log(`Instances:  ${instancesNum === 999 ? 'Unlimited' : instancesNum} machine${instancesNum === 1 ? '' : 's'}`);
console.log(`Expires:    ${payload.expiresAt.slice(0, 10)} (end of ${monthLabel(expiry)} + 7 day grace)`);
console.log(`Features:   ${Object.entries(payload.features).filter(([,v]) => v === true || (typeof v === 'number' && v !== 0)).map(([k]) => k).join(', ')}`);
if (machineId) console.log(`Machine ID: ${machineId}  (bound — only this machine can activate)`);
if (payload.whiteLabelConfig) console.log(`White-label: ${payload.whiteLabelConfig.appName}`);
if (Object.keys(featureOverrides).length) {
  const granted = enableList.length  ? `+[${enableList.join(', ')}]` : '';
  const revoked = disableList.length ? `-[${disableList.join(', ')}]` : '';
  console.log(`Overrides:  ${[granted, revoked].filter(Boolean).join('  ')}`);
}
console.log('\nShare the .lic file with the customer — they upload it via Admin → License.');
console.log('');
