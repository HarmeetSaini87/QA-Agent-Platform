/**
 * middleware.ts — Express auth + RBAC middleware
 */

import { Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import { Role, ApiKey } from '../data/types';
import { readAll, writeAll, APIKEYS } from '../data/store';
import { getLicensePayload, loadStoredLicense } from '../utils/licenseManager';

// Augment Express session type
declare module 'express-session' {
  interface SessionData {
    userId:   string;
    username: string;
    role:     Role;
    loginAt:  string;
  }
}

/** Require authenticated session — redirects to /login for browser requests */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.session?.userId) { next(); return; }

  // Bearer API key path — same logic as requireAuthOrApiKey, lets CI/CD requests pass the global gate
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const raw  = authHeader.slice(7).trim();
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const keys = readAll<ApiKey>(APIKEYS);
    const key  = keys.find(k => k.keyHash === hash && (k.expiresAt === null || new Date(k.expiresAt) > new Date()));
    if (key) {
      const updated = keys.map(k => k.id === key.id ? { ...k, lastUsedAt: new Date().toISOString() } : k);
      writeAll(APIKEYS, updated);
      (req as any).apiKeyId  = key.id;
      (req as any).apiKeyName = key.name;
      (req as any).apiKeyProjectId = key.projectId;
      next(); return;
    }
  }

  // Use originalUrl (not req.path, which strips mount prefix) to distinguish API vs browser
  if (req.originalUrl.startsWith('/api/')) {
    res.status(401).json({ error: 'Unauthorized' });
  } else {
    res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  }
}

/**
 * Require editor or admin role — blocks viewers from write operations.
 * Use on all POST/PUT/PATCH/DELETE endpoints that mutate project data.
 */
export function requireEditor(req: Request, res: Response, next: NextFunction): void {
  // Allow API-key-authenticated requests through (key issuance implies editor-level trust)
  if ((req as any).apiKeyId) { next(); return; }
  if (!req.session?.userId) {
    if (req.originalUrl.startsWith('/api/')) { res.status(401).json({ error: 'Unauthorized' }); return; }
    res.redirect('/login'); return;
  }
  if (req.session.role === 'viewer') {
    res.status(403).json({ error: 'Forbidden — your account is View Only. Contact an admin to request editor access.' });
    return;
  }
  // Block write operations when license is expired
  // Uses loadStoredLicense (reads raw file) to distinguish expired vs no-license
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const stored = loadStoredLicense();
    if (stored && new Date(stored.payload.expiresAt) < new Date()) {
      res.status(403).json({ error: 'Your license has expired. Please renew or activate a new license to continue.' });
      return;
    }
  }
  next();
}

/** Require admin role — returns 403 if not admin */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.session?.userId) {
    if (req.originalUrl.startsWith('/api/')) { res.status(401).json({ error: 'Unauthorized' }); return; }
    res.redirect('/login'); return;
  }
  if (req.session.role !== 'admin') {
    if (req.path.startsWith('/api/')) { res.status(403).json({ error: 'Forbidden — admin only' }); return; }
    res.status(403).send('Access denied');
    return;
  }
  next();
}

/**
 * Accepts either a valid session cookie OR `Authorization: Bearer <rawKey>`.
 * Bearer key is SHA-256 hashed and looked up in apikeys.json.
 * On success: updates lastUsedAt and attaches req.apiKeyId for audit.
 */
export function requireAuthOrApiKey(req: Request, res: Response, next: NextFunction): void {
  // 1. Session auth (normal browser path)
  if (req.session?.userId) { next(); return; }

  // 2. Bearer token path (CI/CD pipelines)
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const raw  = authHeader.slice(7).trim();
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const keys = readAll<ApiKey>(APIKEYS);
    const key  = keys.find(k => k.keyHash === hash && (k.expiresAt === null || new Date(k.expiresAt) > new Date()));
    if (key) {
      // Update lastUsedAt without blocking
      const updated = keys.map(k => k.id === key.id ? { ...k, lastUsedAt: new Date().toISOString() } : k);
      writeAll(APIKEYS, updated);
      (req as any).apiKeyId  = key.id;
      (req as any).apiKeyName = key.name;
      (req as any).apiKeyProjectId = key.projectId;
      next(); return;
    }
  }

  res.status(401).json({ error: 'Unauthorized' });
}

/** Escape HTML to prevent XSS in any server-rendered output */
export function escHtml(str: string): string {
  return str
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;')
    .replace(/'/g,  '&#039;');
}

/** Strip HTML tags from user input */
export function sanitizeInput(str: string): string {
  return str.replace(/<[^>]*>/g, '').trim();
}

/**
 * requireBrowserOrigin — blocks non-browser callers (agents, curl, node-fetch, scripts).
 * Checks that Origin or Referer header matches the server's own host.
 * Apply to any write route that must only be triggered by a human in the browser UI.
 */
export function requireBrowserOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin  = req.headers['origin']  as string | undefined;
  const referer = req.headers['referer'] as string | undefined;
  const host    = req.headers['host']    as string | undefined;

  const source = origin || referer || '';
  if (!host || !source) {
    res.status(403).json({ error: 'Forbidden: request must originate from the browser UI' });
    return;
  }

  try {
    const sourceHost = new URL(source).host;
    if (sourceHost !== host) {
      res.status(403).json({ error: 'Forbidden: cross-origin write not allowed' });
      return;
    }
  } catch {
    res.status(403).json({ error: 'Forbidden: invalid origin header' });
    return;
  }

  next();
}

/** Require that the current license (auto-trial or keyed) has not expired.
 *  Apply to all create/edit routes — read-only and delete routes are not blocked. */
export function requireLicenseActive(_req: Request, res: Response, next: NextFunction): void {
  const p = getLicensePayload();
  if (!p) { res.status(403).json({ error: 'No active license. Activate a license to continue.' }); return; }
  if (new Date(p.expiresAt) < new Date()) {
    res.status(403).json({ error: 'Your license has expired. Please renew or activate a new license.' });
    return;
  }
  next();
}
