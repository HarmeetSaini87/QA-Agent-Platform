/**
 * licenseManager.ts — P1 + P1-EG License Infrastructure
 *
 * Key format (v2, P1-EG):
 *   QAP-{TIER}-{ORG_ID}-{EXPIRY_YYYYMM}-{SEATS}-{INSTANCES}-{CHECKSUM}
 *   Example: QAP-TEAM-ACME001-202612-010-001-A3F7
 *
 * Key format (v1, P1 — backward compat):
 *   QAP-{TIER}-{ORG_ID}-{EXPIRY_YYYYMM}-{SEATS}-{CHECKSUM}
 *   Treated as maxInstances = 1
 *
 * Tier codes:  STR=starter  TEAM=team  ENT=enterprise
 * Seats:       001–998 = count; 999 = unlimited (-1 internally)
 * Instances:   001–099 = count; 999 = unlimited (-1 internally)
 * Checksum:    first 4 hex chars of HMAC-SHA256(key_body, VENDOR_SECRET)
 *
 * Machine binding (P1-EG):
 *   machineId = SHA-256(primaryMAC + hostname + cpuModel + osPlatform + osArch).slice(0,32)
 *   Stored encrypted in license.json; verified on every server startup.
 *   Mismatch → server refuses to start (unless QA_SKIP_MACHINE_CHECK=1).
 */

import * as crypto      from 'crypto';
import * as fs          from 'fs';
import * as os          from 'os';
import * as path        from 'path';
import { execSync }     from 'child_process';
import { LicensePayload, FeatureKey } from '../data/types';
import { logger }       from './logger';

// VENDOR_SECRET retained for backward compat (existing stored HMAC keys in license.json).
// New license issuance uses RSA .lic files only — HMAC keys no longer accepted via API.
export const VENDOR_SECRET = process.env.QA_VENDOR_SECRET ?? 'qa-agent-platform-vendor-secret-v1';

// P3-03: Bundled RSA public key — safe to ship, used only to VERIFY signatures.
// Private key stays on vendor machine only (tools/vendor-private.pem).
const VENDOR_PUBLIC_KEY_B64 = 'LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUFyUDJRK2FDbmk4NVU5emxOVnVFVAoxU0FVZDVrYmhtZUF0M1drY25rci9TSEtSODFXZHNHRVQxSlBWNUtKY3o5VHVCWW8vYTNSRVFQVTBETVE0OE1CCjgvdkxmM1AvbXJjWUNzTWlkNEhmYlJHQU5zSWtTbmdyTnRmVEpNejQ3NE1leTlvWWtGL0JoT3pJTlZjL1dsdnkKd0I5OW1Pbk9xa0ZlSnFQY1ZQSzl4NVVYWG1peHdqUkIvL0wvWDZjMEZsY1k0MzFEVWxYaldrM3ZwazFpZFpTRApUWXlSSGluVXZWUCtGQ29kTTE2ckNONWR3RjVYdk5IWG95QTNKTHlRQk9ENzhHZldCTmlYWEJPUnAvaWxKZnkzCjZwc2E2dXp4Z3FWRFRXK0RuL0dLUGg4YWp4RDIrUjl2WWZrZDZaUWp1M1pZTDliVXVCcVdUSnoxVGYyc2YvaWoKTFFJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0tCg==';

function getVendorPublicKeyPem(): string | null {
  try {
    return Buffer.from(VENDOR_PUBLIC_KEY_B64, 'base64').toString('utf-8');
  } catch { return null; }
}

const LICENSE_FILE = path.resolve('data', 'license.json');
const GRACE_DAYS   = 7;

// ── Encryption helpers (AES-256-GCM) ─────────────────────────────────────────

function getEncKey(): Buffer {
  const secret = process.env.QA_SECRET_KEY ?? 'qa-agent-default-enc-key-32chars!';
  return crypto.scryptSync(secret, 'qa-license-salt-v1', 32);
}

function encrypt(text: string): string {
  const key    = getEncKey();
  const iv     = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc    = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag    = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decrypt(encText: string): string {
  const [ivHex, tagHex, dataHex] = encText.split(':');
  const key      = getEncKey();
  const iv       = Buffer.from(ivHex,   'hex');
  const tag      = Buffer.from(tagHex,  'hex');
  const data     = Buffer.from(dataHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// ── P1-EG-01: Machine fingerprint ────────────────────────────────────────────
//
// Multi-signal fingerprint — works across physical, VM, cloud, container.
// Signal priority (most stable → least stable):
//   S1: Windows MachineGuid (registry) — stable for OS lifetime, survives NIC/hardware changes
//   S2: BIOS/System UUID (wmic)        — hardware-level, stable across OS reinstalls on same HW
//   S3: System drive volume serial     — stable unless drive replaced/reformatted
//   S4: Stable physical MAC            — virtual/VPN adapters filtered out
//   S5: hostname + CPU + platform      — soft entropy, always available
//
// Final ID = SHA-256(S1|S2|S3|S4|S5).slice(0,32)
// If S1+S2 are available the ID is rock-solid on any machine type.
// Falls back gracefully — at minimum S5 is always present.

let _cachedMachineId: string | null = null;

function _runCmd(cmd: string): string {
  try {
    return execSync(cmd, { timeout: 3000, windowsHide: true, stdio: ['ignore','pipe','ignore'] })
      .toString().trim().replace(/\s+/g, ' ');
  } catch { return ''; }
}

// Virtual/VPN adapter name fragments to exclude when picking primary MAC
const VIRTUAL_NIC_PATTERNS = [
  'virtual', 'vmware', 'vmnet', 'vethernet', 'hyper-v', 'hyperv',
  'virtualbox', 'vbox', 'tap', 'tun', 'vpn', 'nordvpn', 'openvpn',
  'wireguard', 'docker', 'loopback', 'bluetooth', 'isatap', 'teredo',
  '6to4', 'ppoe', 'wan miniport', 'kernel debug', 'microsoft wi-fi',
];

function _getStableMAC(): string {
  const nets = os.networkInterfaces();
  const candidates: string[] = [];
  for (const [name, ifaces] of Object.entries(nets)) {
    const nameLower = name.toLowerCase();
    if (VIRTUAL_NIC_PATTERNS.some(p => nameLower.includes(p))) continue;
    for (const n of (ifaces ?? [])) {
      if (!n.internal && n.mac && n.mac !== '00:00:00:00:00:00') {
        candidates.push(n.mac);
      }
    }
  }
  // Sort for determinism — same result regardless of enumeration order
  candidates.sort();
  return candidates[0] ?? '';
}

function _getWindowsMachineGuid(): string {
  if (os.platform() !== 'win32') return '';
  const val = _runCmd(
    'powershell -NoProfile -Command "(Get-ItemProperty HKLM:\\SOFTWARE\\Microsoft\\Cryptography).MachineGuid"'
  );
  return /^[0-9a-f-]{30,}/i.test(val) ? val.toLowerCase() : '';
}

function _getBiosUuid(): string {
  if (os.platform() !== 'win32') return '';
  // PowerShell CIM (works on all modern Windows — wmic deprecated in Win11/Server2025)
  const val = _runCmd(
    'powershell -NoProfile -Command "(Get-CimInstance Win32_ComputerSystemProduct).UUID"'
  );
  if (val && /^[0-9a-f-]{30,}/i.test(val) &&
      !val.match(/^f{8}/i) && !val.match(/^0{8}/i) &&
      val.toUpperCase() !== 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF' &&
      val.toUpperCase() !== '00000000-0000-0000-0000-000000000000') {
    return val.toLowerCase().trim();
  }
  return '';
}

function _getVolumeSerial(): string {
  if (os.platform() !== 'win32') return '';
  // Try PowerShell CIM first
  let val = _runCmd(
    'powershell -NoProfile -Command "(Get-CimInstance Win32_LogicalDisk -Filter \'DeviceID=\\\"C:\\\"\').VolumeSerialNumber"'
  );
  if (val && /^[A-F0-9]{4,}$/i.test(val.trim())) return val.trim().toLowerCase();
  // Fallback: vol command (always available on all Windows)
  val = _runCmd('cmd /c vol C:');
  const m = val.match(/[A-F0-9]{4}-[A-F0-9]{4}/i);
  return m ? m[0].replace('-', '').toLowerCase() : '';
}

export function getMachineId(): string {
  if (_cachedMachineId) return _cachedMachineId;

  const s1 = _getWindowsMachineGuid();                                          // registry GUID
  const s2 = _getBiosUuid();                                                    // BIOS UUID
  const s3 = _getVolumeSerial();                                                // C: serial
  const s4 = _getStableMAC();                                                   // physical MAC
  const s5 = [os.hostname(), (os.cpus()[0]?.model ?? '').replace(/\s+/g, ' ').trim(), os.platform(), os.arch()].join('|');

  const raw = [s1, s2, s3, s4, s5].join('||');
  _cachedMachineId = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return _cachedMachineId;
}

// Exposed for the check-machine-id tool and license status API
export function getMachineIdComponents(): Record<string, string> {
  return {
    windowsMachineGuid: _getWindowsMachineGuid(),
    biosUuid:           _getBiosUuid(),
    volumeSerial:       _getVolumeSerial(),
    stableMAC:          _getStableMAC(),
    hostname:           os.hostname(),
    cpuModel:           (os.cpus()[0]?.model ?? '').replace(/\s+/g, ' ').trim(),
    platform:           os.platform(),
    arch:               os.arch(),
    machineId:          getMachineId(),
  };
}

// ── P1-EG-02: Key parsing (v1 + v2) ──────────────────────────────────────────

export interface ParsedKey {
  tier:         'starter' | 'team' | 'enterprise' | 'trial';
  orgId:        string;
  expiryYYYYMM: string;
  seats:        number;        // -1 = unlimited
  maxInstances: number;        // -1 = unlimited
  raw:          string;
  keyVersion:   1 | 2;
}

export function parseLicenseKey(key: string): ParsedKey | null {
  const parts = key.trim().toUpperCase().split('-');
  if (parts[0] !== 'QAP') return null;

  const tierMap: Record<string, ParsedKey['tier']> = {
    STR: 'starter', TEAM: 'team', ENT: 'enterprise', EVAL: 'trial',
  };

  // v2: 7 parts — QAP-TIER-ORG-EXPIRY-SEATS-INSTANCES-CHECKSUM
  if (parts.length === 7) {
    const [, tier, orgId, expiry, seatsStr, instancesStr, checksum] = parts;
    if (!tierMap[tier])                          return null;
    if (!/^\d{6}$/.test(expiry))                 return null;
    if (!/^\d{3}$/.test(seatsStr))               return null;
    if (!/^\d{3}$/.test(instancesStr))           return null;
    if (!/^[A-F0-9]{4}$/.test(checksum))         return null;

    const body     = `QAP-${tier}-${orgId}-${expiry}-${seatsStr}-${instancesStr}`;
    const expected = crypto.createHmac('sha256', VENDOR_SECRET)
      .update(body).digest('hex').toUpperCase().slice(0, 4);
    if (expected !== checksum) return null;

    const seatsRaw     = parseInt(seatsStr, 10);
    const instancesRaw = parseInt(instancesStr, 10);
    return {
      tier:         tierMap[tier],
      orgId,
      expiryYYYYMM: expiry,
      seats:        seatsRaw     === 999 ? -1 : seatsRaw,
      maxInstances: instancesRaw === 999 ? -1 : instancesRaw,
      raw:          key.trim().toUpperCase(),
      keyVersion:   2,
    };
  }

  // v1 backward compat: 6 parts — QAP-TIER-ORG-EXPIRY-SEATS-CHECKSUM
  if (parts.length === 6) {
    const [, tier, orgId, expiry, seatsStr, checksum] = parts;
    if (!tierMap[tier])                          return null;
    if (!/^\d{6}$/.test(expiry))                 return null;
    if (!/^\d{3}$/.test(seatsStr))               return null;
    if (!/^[A-F0-9]{4}$/.test(checksum))         return null;

    const body     = `QAP-${tier}-${orgId}-${expiry}-${seatsStr}`;
    const expected = crypto.createHmac('sha256', VENDOR_SECRET)
      .update(body).digest('hex').toUpperCase().slice(0, 4);
    if (expected !== checksum) return null;

    const seatsRaw = parseInt(seatsStr, 10);
    return {
      tier:         tierMap[tier],
      orgId,
      expiryYYYYMM: expiry,
      seats:        seatsRaw === 999 ? -1 : seatsRaw,
      maxInstances: 1,   // legacy keys → single machine
      raw:          key.trim().toUpperCase(),
      keyVersion:   1,
    };
  }

  return null;
}

// ── Feature gate map ──────────────────────────────────────────────────────────

function featuresForTier(tier: ParsedKey['tier']): LicensePayload['features'] {
  switch (tier) {
    case 'enterprise':
      return { recorder: true, debugger: true, scheduler: true, sso: true,  apiAccess: true,  whiteLabel: true,  auditDays: -1, maxProjects: -1 };
    case 'team':
      return { recorder: true, debugger: true, scheduler: true, sso: true,  apiAccess: false, whiteLabel: false, auditDays: 90, maxProjects: -1 };
    case 'trial':
      // Full features except SSO/API/white-label — 30-day evaluation, no machine binding
      // OLD: maxProjects: -1 — trial incorrectly allowed unlimited projects
      return { recorder: true, debugger: true, scheduler: true, sso: false, apiAccess: false, whiteLabel: false, auditDays: 7, maxProjects: 3 };
    case 'starter':
    default:
      return { recorder: true, debugger: true, scheduler: false, sso: false, apiAccess: false, whiteLabel: false, auditDays: 30, maxProjects: 1 };
  }
}

// ── Expiry calculation ────────────────────────────────────────────────────────

export function calcExpiresAt(expiryYYYYMM: string): string {
  const year       = parseInt(expiryYYYYMM.slice(0, 4), 10);
  const month      = parseInt(expiryYYYYMM.slice(4, 6), 10) - 1;
  const endOfMonth = new Date(Date.UTC(year, month + 1, 0));
  endOfMonth.setUTCDate(endOfMonth.getUTCDate() + GRACE_DAYS);
  return endOfMonth.toISOString();
}

// ── Key validation → LicensePayload ──────────────────────────────────────────

export async function validateLicenseKey(key: string): Promise<LicensePayload | null> {
  const parsed = parseLicenseKey(key);
  if (!parsed) return null;
  return {
    tier:         parsed.tier,
    orgId:        parsed.orgId,
    orgName:      parsed.orgId,   // Phase 3: enriched from license server
    seats:        parsed.seats,
    maxInstances: parsed.maxInstances,
    expiresAt:    calcExpiresAt(parsed.expiryYYYYMM),
    features:     featuresForTier(parsed.tier),
  };
}

// ── Enterprise .lic file validation ──────────────────────────────────────────

export interface LicFile {
  payload:   LicensePayload;
  issuedAt:  string;
  signature: string;
}

// P3-03: Validate a .lic file — RSA signature + expiry + optional machineId binding.
// publicKeyPem: override for testing; defaults to bundled VENDOR_PUBLIC_KEY_B64.
// skipMachineCheck: set true only in transfer/admin flows where machine hasn't been rebound yet.
export function validateLicFile(
  licPath:        string,
  publicKeyPem?:  string,
  skipMachineCheck = false,
): LicensePayload | null {
  try {
    const raw: LicFile = JSON.parse(fs.readFileSync(licPath, 'utf-8'));

    // RSA signature verification
    const keyPem = publicKeyPem ?? getVendorPublicKeyPem();
    if (!keyPem) return null;    // no public key configured — cannot verify
    const body   = JSON.stringify({ payload: raw.payload, issuedAt: raw.issuedAt });
    const verify = crypto.createVerify('RSA-SHA256');
    verify.update(body);
    if (!verify.verify(keyPem, raw.signature, 'hex')) return null;

    // Expiry check
    if (new Date(raw.payload.expiresAt) < new Date()) return null;

    // P3-02/P3-03: Machine binding — if machineId signed into .lic, verify it matches
    if (!skipMachineCheck && raw.payload.machineId) {
      if (process.env.QA_SKIP_MACHINE_CHECK !== '1') {
        if (raw.payload.machineId !== getMachineId()) return null;
      }
    }

    return raw.payload;
  } catch { return null; }
}

// Re-verify RSA signature on a .lic from its stored path — used at startup (P3-04)
export function reVerifyStoredLic(licPath: string): boolean {
  return validateLicFile(licPath, undefined, false) !== null;
}

// ── RSA-mandatory enforcement (truly forgery-proof) ──────────────────────────
//
// A paid license is ONLY trusted when it is backed by a valid RSA-signed .lic
// (signature verified with the bundled vendor public key). This closes the
// local-forgery path: a local admin who extracts QA_SECRET_KEY from .env could
// otherwise fabricate an AES-encrypted payload (any tier/expiry) with NO .lic and
// have it trusted. Without the vendor PRIVATE key, a valid RSA signature cannot
// be produced — so RSA-backing cannot be forged.
//
// Migration grace: existing installs activated via the old (pre-RSA) path have no
// .lic. To avoid locking them out instantly, unsigned paid licenses are still
// honored — WITH loud warnings — until an ABSOLUTE deadline (non-resettable; a
// per-install clock could be reset by a local admin to keep the window open
// forever). After the deadline, an RSA-signed .lic is mandatory.
//
// Override the deadline via QA_LEGACY_LICENSE_DEADLINE (ISO date) for testing.
const LEGACY_LICENSE_DEADLINE = new Date(
  process.env.QA_LEGACY_LICENSE_DEADLINE ?? '2026-09-30T23:59:59Z'
);

// True when the stored license is backed by a valid, RSA-signature-verified .lic.
export function isRsaBacked(stored: { payload: LicensePayload; licFilePath?: string } | null): boolean {
  if (!stored?.licFilePath) return false;
  try {
    if (!fs.existsSync(stored.licFilePath)) return false;
  } catch { return false; }
  return validateLicFile(stored.licFilePath, undefined, false) !== null;
}

// ── P1-EG-03: Persistent storage — fully encrypted, no plaintext payload ────────
//
// Gap fix: entire LicensePayload (including expiresAt) is AES-256-GCM encrypted.
// Editing license.json directly cannot extend expiry — tampered ciphertext fails
// decryption and getLicensePayload() returns null → server enters read-only mode.

interface StoredLicense {
  encKey:       string;   // AES-256-GCM encrypted license key (or '.lic' sentinel)
  encMachineId: string;   // AES-256-GCM encrypted machineId
  encPayload:   string;   // AES-256-GCM encrypted JSON(LicensePayload) — NO plaintext
  activatedAt:  string;
  licFilePath?: string;   // P3-04: absolute path to .lic file (for RSA re-verify on startup)
}

export function storeLicense(key: string, payload: LicensePayload, licFilePath?: string): void {
  fs.mkdirSync(path.resolve('data'), { recursive: true });
  const stored: StoredLicense = {
    encKey:       encrypt(key),
    // Trial licenses skip machine binding; others bind to current machine
    encMachineId: encrypt(payload.tier === 'trial' ? '' : getMachineId()),
    encPayload:   encrypt(JSON.stringify(payload)),
    activatedAt:  new Date().toISOString(),
    ...(licFilePath ? { licFilePath } : {}),
  };
  fs.writeFileSync(LICENSE_FILE, JSON.stringify(stored, null, 2));
}

export function loadStoredLicense(): { key: string; payload: LicensePayload; machineId: string; licFilePath?: string } | null {
  try {
    if (!fs.existsSync(LICENSE_FILE)) return null;
    const stored: StoredLicense = JSON.parse(fs.readFileSync(LICENSE_FILE, 'utf-8'));

    // Backward compat: old format had plaintext payload field
    let payload: LicensePayload;
    if (stored.encPayload) {
      payload = JSON.parse(decrypt(stored.encPayload)) as LicensePayload;
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      payload = (stored as any).payload as LicensePayload;
    }

    const key         = decrypt(stored.encKey);
    const machineId   = stored.encMachineId ? decrypt(stored.encMachineId) : '';
    const licFilePath = stored.licFilePath;
    return { key, payload, machineId, licFilePath };
  } catch { return null; }
}

// P3-04: On startup, re-verify RSA signature of stored .lic file (tamper detection)
export type LicFileStartupResult =
  | { ok: true }
  | { ok: false; reason: 'lic_file_missing'; path: string }
  | { ok: false; reason: 'lic_file_invalid'; path: string };

export function checkStoredLicFile(): LicFileStartupResult {
  const stored = loadStoredLicense();
  if (!stored?.licFilePath) return { ok: true };   // no .lic used — HMAC key, skip
  const licPath = stored.licFilePath;
  if (!fs.existsSync(licPath)) return { ok: false, reason: 'lic_file_missing', path: licPath };
  // Re-verify full RSA chain (signature + expiry + machineId)
  const valid = reVerifyStoredLic(licPath);
  if (!valid) return { ok: false, reason: 'lic_file_invalid', path: licPath };
  return { ok: true };
}

// P1-EG-05: Re-store with updated machineId (transfer to new machine)
export function transferLicense(): boolean {
  try {
    const stored = loadStoredLicense();
    if (!stored) return false;
    storeLicense(stored.key, stored.payload);  // storeLicense recomputes getMachineId()
    clearLicenseCache();
    return true;
  } catch { return false; }
}

// ── P1-EG-04: Startup machine fingerprint check ───────────────────────────────

export type MachineCheckResult =
  | { ok: true }
  | { ok: false; reason: 'no_license' }
  | { ok: false; reason: 'mismatch'; storedId: string; currentId: string };

export function checkMachineBinding(): MachineCheckResult {
  if (process.env.QA_SKIP_MACHINE_CHECK === '1') return { ok: true };

  const stored = loadStoredLicense();
  if (!stored) return { ok: false, reason: 'no_license' };
  // Trial licenses have no machine binding
  if (stored.payload.tier === 'trial') return { ok: true };
  if (!stored.machineId) return { ok: true };  // pre-P1-EG license → allow (no binding stored)

  const current = getMachineId();
  if (stored.machineId === current) return { ok: true };

  return { ok: false, reason: 'mismatch', storedId: stored.machineId, currentId: current };
}

// ── Active license payload (runtime cache) ────────────────────────────────────
//
// Gap fix: expiry is checked on EVERY call against current time — not just at
// first load. A license that expires while the server is running will be detected
// on the next request that calls getLicensePayload(), without a server restart.

let _cachedPayload: LicensePayload | null | undefined = undefined;

export function isExpired(payload: LicensePayload): boolean {
  // QA_FORCE_EXPIRED=1 — forces expired state for testing without waiting for real expiry
  if (process.env.QA_FORCE_EXPIRED === '1') return true;
  return new Date(payload.expiresAt) < new Date();
}

export function getLicensePayload(): LicensePayload | null {
  // Always re-check expiry against wall clock — even on cached payload
  if (_cachedPayload !== undefined && _cachedPayload !== null) {
    if (isExpired(_cachedPayload)) {
      _cachedPayload = null;   // expire the cache
      return null;
    }
    return _cachedPayload;
  }
  if (_cachedPayload === null) return null;  // already known invalid

  const stored = loadStoredLicense();
  if (!stored)                { _cachedPayload = null; return null; }
  if (isExpired(stored.payload)) { _cachedPayload = null; return null; }

  // NEW (RSA-mandatory): a PAID license must be backed by a valid RSA-signed .lic.
  // Trial licenses (auto-trial, no .lic) remain allowed. Legacy unsigned paid
  // licenses are honored only until the migration deadline, then rejected
  // (server falls back to read-only / auto-trial). This is what makes licensing
  // truly forgery-proof — see isRsaBacked + LEGACY_LICENSE_DEADLINE above.
  // OLD: _cachedPayload = stored.payload; return _cachedPayload;
  const isTrial = stored.payload.tier === 'trial';
  if (!isTrial && !isRsaBacked(stored)) {
    if (new Date() <= LEGACY_LICENSE_DEADLINE) {
      logger.warn(
        `[license] UNSIGNED license honored under migration grace until ` +
        `${LEGACY_LICENSE_DEADLINE.toISOString().slice(0, 10)}. Re-issue an RSA-signed ` +
        `.lic before then, or the server will drop to read-only.`
      );
    } else {
      logger.error(
        '[license] Unsigned (non-RSA) license REJECTED — an RSA-signed .lic is now ' +
        'mandatory. Entering read-only/trial. Re-activate with a valid .lic file.'
      );
      _cachedPayload = null;
      return null;
    }
  }

  _cachedPayload = stored.payload;
  return _cachedPayload;
}

export function refreshLicenseCache(payload: LicensePayload): void {
  _cachedPayload = payload;
}

export function clearLicenseCache(): void {
  _cachedPayload = undefined;
}

// ── Auto-Trial (Option A) ─────────────────────────────────────────────────────
// Called at server startup when no license.json exists.
// Activates a 14-day local trial — all features, 3 seats, no machine binding.
// The trial key sentinel 'AUTO-TRIAL' is never validated as a real key.

export const AUTO_TRIAL_DAYS = 14;

export function activateAutoTrial(): LicensePayload {
  // OLD: always activated new trial — caused 14-day reset on every restart after expiry
  // FIX: if license file already exists (even expired), do NOT overwrite with fresh trial
  if (fs.existsSync(LICENSE_FILE)) {
    const stored = loadStoredLicense();
    if (stored) return stored.payload; // return existing payload, do not reset
  }
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + AUTO_TRIAL_DAYS);

  const payload: LicensePayload = {
    tier:         'trial',
    orgId:        'AUTO-TRIAL',
    orgName:      'Trial',
    seats:        3,
    maxInstances: 1,
    expiresAt:    expiresAt.toISOString(),
    features: {
      recorder:    true,
      debugger:    true,
      scheduler:   true,
      sso:         false,
      apiAccess:   true,
      whiteLabel:  false,
      auditDays:   30,
      maxProjects: 3,
    },
  };

  storeLicense('AUTO-TRIAL', payload);
  refreshLicenseCache(payload);
  return payload;
}

export function isAutoTrial(): boolean {
  const stored = loadStoredLicense();
  return stored?.key === 'AUTO-TRIAL';
}

export function trialDaysRemaining(): number {
  const p = getLicensePayload();
  if (!p || p.tier !== 'trial') return 0;
  const now     = new Date();
  const expires = new Date(p.expiresAt);
  // Calendar-day diff — drops at midnight, not at exact activation time
  // OLD: Math.ceil on raw ms — stayed at 14 on day 2 if activated late at night
  const todayMidnight   = new Date(now.getFullYear(),     now.getMonth(),     now.getDate());
  const expiresMidnight = new Date(expires.getFullYear(), expires.getMonth(), expires.getDate());
  return Math.max(0, Math.round((expiresMidnight.getTime() - todayMidnight.getTime()) / 86400000));
}

// Periodic expiry enforcement — call from server on an interval.
// Returns true if license just transitioned from valid → expired.
export function checkExpiryTick(): boolean {
  if (_cachedPayload === undefined || _cachedPayload === null) return false;
  if (isExpired(_cachedPayload)) {
    _cachedPayload = null;
    return true;   // just expired — caller should log + notify
  }
  return false;
}

// ── Feature gate ──────────────────────────────────────────────────────────────

export function isFeatureEnabled(feature: keyof LicensePayload['features']): boolean {
  const p = getLicensePayload();
  if (!p) return false;

  // P4-01: Vendor-signed feature overrides take precedence over tier defaults.
  // Only present in RSA-signed .lic files — cannot be forged in HMAC keys.
  if (p.featureOverrides && (feature as FeatureKey) in p.featureOverrides) {
    const override = p.featureOverrides[feature as FeatureKey];
    if (typeof override === 'boolean') return override;
  }

  const val = p.features[feature];
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number')  return val !== 0;
  return false;
}

// ── Seat tracking ─────────────────────────────────────────────────────────────
// In-memory Map: userId → session count (multi-tab safe).
// Rehydrated from SQLite sessions on server startup via syncSeatsFromSessions().

const _userSessions = new Map<string, number>();
// Flag: true until syncSeatsFromSessions() has been called at least once.
// Prevents race condition where logins arrive before the map is rehydrated.
let _seatSyncPending = true;

export function recordLogin(userId: string): void {
  _userSessions.set(userId, (_userSessions.get(userId) ?? 0) + 1);
}

export function recordLogout(userId: string): void {
  const n = (_userSessions.get(userId) ?? 1) - 1;
  if (n <= 0) _userSessions.delete(userId);
  else        _userSessions.set(userId, n);
}

export function getSeatsUsed(): number {
  return _userSessions.size;
}

export function getActiveUserIds(): Set<string> {
  return new Set(_userSessions.keys());
}

export function isSeatAvailable(userId: string): boolean {
  const p = getLicensePayload();
  if (!p) return true;
  if (p.seats === -1) return true;
  // Block all new logins until seat map is rehydrated from SQLite after server restart
  if (_seatSyncPending) return false;
  if (_userSessions.has(userId)) return true;
  return _userSessions.size < p.seats;
}

// P2-03: Called once at server startup — rebuilds in-memory seat map from
// the persisted SQLite session store so restart doesn't zero out counts.
export function syncSeatsFromSessions(activeUserIds: string[]): void {
  _userSessions.clear();
  for (const uid of activeUserIds) {
    _userSessions.set(uid, (_userSessions.get(uid) ?? 0) + 1);
  }
  _seatSyncPending = false;  // seat map is now reliable — allow logins
}

// P2-04: Returns fraction of seats used (0–1). -1 if unlimited.
export function getSeatUsageRatio(): number {
  const p = getLicensePayload();
  if (!p || p.seats === -1) return -1;
  if (p.seats === 0) return 1;
  return _userSessions.size / p.seats;
}
