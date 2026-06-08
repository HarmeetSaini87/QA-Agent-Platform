import { Router, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import multer from 'multer';
import { requireAuth } from '../../auth/middleware';
import { getDeviceCatalog, getDeviceByName } from '../../mobile/device-catalog';
import { encryptCredential } from '../../mobile/mobile-crypto';
import { localWebProvider } from '../../mobile/providers/local-web';
import { pCloudyProvider } from '../../mobile/providers/pcloudy';
import { lambdaTestProvider } from '../../mobile/providers/lambdatest';
import { browserStackProvider } from '../../mobile/providers/browserstack';
import type { MobileProvider } from '../../mobile/provider.interface';
import Anthropic from '@anthropic-ai/sdk';
import type { Application } from 'express';

const MOBILE_CONFIG_PATH = path.resolve('data', 'mobile-config.json');
const MOBILE_RUNS_DIR    = path.resolve('data', 'mobile-runs');
const APP_UPLOAD_DIR     = path.resolve('data', 'mobile-apps');

[MOBILE_RUNS_DIR, APP_UPLOAD_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));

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

export function registerMobileRoutes(app: Application): void {
  const router = Router();

  router.get('/devices', requireAuth, (_req: Request, res: Response) => {
    res.json(getDeviceCatalog());
  });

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

  router.post('/generate-test', requireAuth, async (req: Request, res: Response) => {
    const { description, appType } = req.body as { description: string; appType: 'android' | 'ios' | 'mobile-web' };
    if (!description) { res.status(400).json({ error: 'description is required' }); return; }

    const client = new Anthropic();
    const systemPrompt = appType === 'mobile-web'
      ? 'You are an expert Playwright test engineer. Generate a Playwright TypeScript test for a mobile web browser. Use playwright.devices for device emulation. Return ONLY the test code, no explanation.'
      : `You are an expert Appium test engineer. Generate a WebdriverIO + Appium test for ${appType === 'ios' ? 'iOS (XCUITest)' : 'Android (UiAutomator2)'}. Use async/await and describe/it blocks. Return ONLY the test code, no explanation.`;

    try {
      const message = await client.messages.create({
        model:      'claude-sonnet-4-6',
        max_tokens: 2048,
        system:     systemPrompt,
        messages:   [{ role: 'user', content: description }],
      });
      const script = message.content
        .filter(b => b.type === 'text')
        .map(b => (b as { type: 'text'; text: string }).text)
        .join('');
      res.json({ script, appType });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI generation failed';
      res.status(500).json({ error: msg });
    }
  });

  router.post('/run', requireAuth, async (req: Request, res: Response) => {
    const { deviceNames, testType, providerId, scriptPath, appId, runMode, projectId } = req.body as {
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
    const username = ((req as unknown) as { user?: { username?: string } }).user?.username ?? 'unknown';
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
      fs.writeFileSync(path.join(MOBILE_RUNS_DIR, `${runIds[i]}.json`), JSON.stringify(runRecord, null, 2));
    }

    res.json({ runIds, matrixRunId });
  });

  router.get('/runs', requireAuth, (req: Request, res: Response) => {
    const { projectId, matrixRunId } = req.query as Record<string, string>;
    if (!fs.existsSync(MOBILE_RUNS_DIR)) { res.json([]); return; }
    const runs = fs.readdirSync(MOBILE_RUNS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => { try { return JSON.parse(fs.readFileSync(path.join(MOBILE_RUNS_DIR, f), 'utf-8')); } catch { return null; } })
      .filter(Boolean);
    let filtered = runs;
    if (projectId)   filtered = filtered.filter((r: { projectId?: string }) => r.projectId === projectId);
    if (matrixRunId) filtered = filtered.filter((r: { matrixRunId?: string }) => r.matrixRunId === matrixRunId);
    filtered.sort((a: { startedAt: string }, b: { startedAt: string }) => b.startedAt.localeCompare(a.startedAt));
    res.json(filtered.slice(0, 100));
  });

  router.get('/run/:runId', requireAuth, (req: Request, res: Response) => {
    const filePath = path.join(MOBILE_RUNS_DIR, `${req.params.runId}.json`);
    if (!fs.existsSync(filePath)) { res.status(404).json({ error: 'Run not found' }); return; }
    res.json(JSON.parse(fs.readFileSync(filePath, 'utf-8')));
  });

  app.use('/api/mobile', router);
}
