// src/d365/d365-routes.ts
import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { requireAuth } from '../auth/middleware';
import { encryptCredential } from '../mobile/mobile-crypto';
import { D365Config, D365RunPayload } from './contracts';
import { getD365AccessToken, clearD365TokenCache } from './azure-ad-auth';
import { dataverseList, dataverseCreate, dataverseUpdate } from './dataverse-client';

const router = Router();
const CONFIG_PATH = path.join(process.cwd(), 'data', 'd365-config.json');
const HINTS_PATH = path.join(process.cwd(), 'data', 'd365-locator-hints.json');

function readConfig(): D365Config | null {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) as Partial<D365Config>;
    if (!raw.tenantId || !raw.clientId || !raw.clientSecretEnc || !raw.resourceUrl) return null;
    return raw as D365Config;
  } catch {
    return null;
  }
}

function writeConfig(cfg: D365Config): void {
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf-8');
  fs.renameSync(tmp, CONFIG_PATH);
}

// GET /api/d365/config — returns config (secret masked)
router.get('/config', requireAuth, (_req: Request, res: Response) => {
  const cfg = readConfig();
  if (!cfg) return res.json({ configured: false });
  return res.json({
    configured: true,
    tenantId: cfg.tenantId,
    clientId: cfg.clientId,
    resourceUrl: cfg.resourceUrl,
    apiVersion: cfg.apiVersion,
    clientSecret: '••••••••',
  });
});

// POST /api/d365/config — save config (encrypts client secret)
router.post('/config', requireAuth, (req: Request, res: Response) => {
  const { tenantId, clientId, clientSecret, resourceUrl, apiVersion } = req.body as Record<string, string>;
  if (!tenantId || !clientId || !clientSecret || !resourceUrl) {
    return res.status(400).json({ error: 'tenantId, clientId, clientSecret, resourceUrl are required' });
  }
  const cfg: D365Config = {
    tenantId,
    clientId,
    clientSecretEnc: encryptCredential(clientSecret),
    resourceUrl: resourceUrl.replace(/\/$/, ''),
    apiVersion: apiVersion || '9.2',
  };
  writeConfig(cfg);
  clearD365TokenCache(clientId);
  return res.json({ ok: true });
});

// POST /api/d365/test-auth — verify token fetch works
router.post('/test-auth', requireAuth, async (_req: Request, res: Response) => {
  const cfg = readConfig();
  if (!cfg) return res.status(400).json({ error: 'D365 not configured' });
  try {
    const token = await getD365AccessToken(cfg);
    return res.json({ ok: true, tokenPreview: token.slice(0, 20) + '...' });
  } catch (err: unknown) {
    return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// POST /api/d365/dataverse/list — query DataVerse entity
router.post('/dataverse/list', requireAuth, async (req: Request, res: Response) => {
  const cfg = readConfig();
  if (!cfg) return res.status(400).json({ error: 'D365 not configured' });
  const payload = req.body as D365RunPayload;
  if (!payload.entity) return res.status(400).json({ error: 'entity is required' });
  const result = await dataverseList(cfg, payload);
  return res.json(result);
});

// POST /api/d365/dataverse/create — create DataVerse record
router.post('/dataverse/create', requireAuth, async (req: Request, res: Response) => {
  const cfg = readConfig();
  if (!cfg) return res.status(400).json({ error: 'D365 not configured' });
  const { entity, body } = req.body as { entity: string; body: Record<string, unknown> };
  if (!entity || !body) return res.status(400).json({ error: 'entity and body are required' });
  const result = await dataverseCreate(cfg, entity, body);
  return res.json(result);
});

// PATCH /api/d365/dataverse/update — update a DataVerse record by GUID
router.patch('/dataverse/update', requireAuth, async (req: Request, res: Response) => {
  const cfg = readConfig();
  if (!cfg) return res.status(400).json({ error: 'D365 not configured' });
  const { entity, guid, body } = req.body as { entity: string; guid: string; body: Record<string, unknown> };
  if (!entity || !guid || !body) return res.status(400).json({ error: 'entity, guid, and body are required' });
  const result = await dataverseUpdate(cfg, entity, guid, body);
  return res.json(result);
});

// GET /api/d365/locator-hints — return D365 selector hints for self-healing UI
router.get('/locator-hints', requireAuth, (_req: Request, res: Response) => {
  try {
    const hints = JSON.parse(fs.readFileSync(HINTS_PATH, 'utf-8'));
    return res.json(hints);
  } catch {
    return res.json([]);
  }
});

export function registerD365Routes(app: import('express').Application): void {
  app.use('/api/d365', router);
}
