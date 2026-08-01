import express, { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { readAll, writeAll, findById, upsert, remove, SCRIPTS, SUITES, PROJECTS, FUNCTIONS } from '../../data/store';
import type { TestScript, TestSuite, CommonFunction, BrowserName, Project } from '../../data/types';
import type { RunRecord } from '../helpers/types';
import { requireAuth, requireAuthOrApiKey, requireEditor, requireLicenseActive, sanitizeInput } from '../../auth/middleware';
import { logAudit } from '../../auth/audit';
import { logger } from '../../utils/logger';
import { config } from '../../framework/config';
import { generateCodegenSpec } from '../../utils/codegenGenerator';
import { runs } from '../helpers/state';
import { enqueueRun, MAX_CONCURRENT_RUNS, activeRunCount, runQueue } from '../helpers/run-queue';
import { spawnRunWithSpec, attachDefectInfo } from '../helpers/run-spawner';
import { runCollection } from '../../utils/apiRunner';
import { findById as findStoreById, API_COLLECTIONS, API_ENVS } from '../../data/store';
import type { ApiCollection, ApiEnvironment } from '../../data/types';

export function registerSuitesRoutes(app: express.Application): void {
  app.get('/api/suites/all', requireAuth, (_req: Request, res: Response) => {
    res.json(readAll<TestSuite>(SUITES));
  });

  app.get('/api/suites', (req: Request, res: Response) => {
    const { projectId } = req.query as { projectId?: string };
    if (!projectId) { res.status(400).json({ error: 'projectId required' }); return; }
    res.json(readAll<TestSuite>(SUITES).filter(s => s.projectId === projectId));
  });

  app.get('/api/suites/:id', (req: Request, res: Response) => {
    const suite = findById<TestSuite>(SUITES, req.params.id);
    if (!suite) { res.status(404).json({ error: 'Not found' }); return; }
    const scripts = readAll<TestScript>(SCRIPTS);
    const enriched = { ...suite, scripts: suite.scriptIds.map(sid => scripts.find(s => s.id === sid)).filter(Boolean) };
    res.json(enriched);
  });

  app.post('/api/suites', requireEditor, requireLicenseActive, (req: Request, res: Response) => {
    const body = req.body as Partial<TestSuite>;
    if (!body.projectId || !body.name) { res.status(400).json({ error: 'projectId and name required' }); return; }
    const now = new Date().toISOString();
    const VALID_BROWSERS: BrowserName[] = ['chromium', 'firefox', 'webkit'];
    const suite: TestSuite = {
      id: uuidv4(), projectId: body.projectId, name: sanitizeInput(body.name),
      description: sanitizeInput(body.description ?? ''), scriptIds: body.scriptIds ?? [],
      environmentId: body.environmentId ?? null,
      retries: ([0, 1, 2].includes(body.retries as number) ? body.retries : 0) as 0 | 1 | 2,
      browsers: Array.isArray(body.browsers) ? body.browsers.filter((b): b is BrowserName => VALID_BROWSERS.includes(b as BrowserName)) : ['chromium'],
      beforeEachSteps: Array.isArray(body.beforeEachSteps) ? body.beforeEachSteps : [],
      afterEachSteps: Array.isArray(body.afterEachSteps) ? body.afterEachSteps : [],
      fastMode: !!body.fastMode,
      fastModeSteps: Array.isArray(body.fastModeSteps) ? body.fastModeSteps : [],
      overlayHandlers: Array.isArray(body.overlayHandlers) ? body.overlayHandlers : [],
      flakinessOverrides: body.flakinessOverrides || {},
      createdBy: req.session.username!, createdAt: now,
      modifiedBy: req.session.username!, modifiedAt: now,
    };
    upsert(SUITES, suite);
    res.json({ success: true, id: suite.id });
  });

  app.put('/api/suites/:id', requireEditor, requireLicenseActive, (req: Request, res: Response) => {
    const suite = findById<TestSuite>(SUITES, req.params.id);
    if (!suite) { res.status(404).json({ error: 'Not found' }); return; }
    const body = req.body as Partial<TestSuite>;
    if (body.name) suite.name = sanitizeInput(body.name);
    if (body.description !== undefined) suite.description = sanitizeInput(body.description);
    if (body.scriptIds) suite.scriptIds = body.scriptIds;
    if (body.environmentId !== undefined) suite.environmentId = body.environmentId;
    if (body.retries !== undefined) suite.retries = ([0, 1, 2].includes(body.retries as number) ? body.retries : 0) as 0 | 1 | 2;
    if (Array.isArray(body.browsers)) { const VB: BrowserName[] = ['chromium', 'firefox', 'webkit']; suite.browsers = body.browsers.filter((b): b is BrowserName => VB.includes(b as BrowserName)); if (!suite.browsers.length) suite.browsers = ['chromium']; }
    if (Array.isArray(body.beforeEachSteps)) suite.beforeEachSteps = body.beforeEachSteps;
    if (Array.isArray(body.afterEachSteps)) suite.afterEachSteps = body.afterEachSteps;
    if (body.fastMode !== undefined) suite.fastMode = !!body.fastMode;
    if (Array.isArray(body.fastModeSteps)) suite.fastModeSteps = body.fastModeSteps;
    if (Array.isArray(body.overlayHandlers)) suite.overlayHandlers = body.overlayHandlers;
    if (body.flakinessOverrides) suite.flakinessOverrides = body.flakinessOverrides;
    suite.modifiedBy = req.session.username!;
    suite.modifiedAt = new Date().toISOString();
    upsert(SUITES, suite);
    res.json({ success: true });
  });

  app.delete('/api/suites/bulk', requireEditor, (req: Request, res: Response) => {
    const { ids } = req.body as { ids?: string[] };
    if (!Array.isArray(ids) || ids.length === 0) { res.status(400).json({ error: 'ids array required' }); return; }
    const deleted: string[] = [];
    for (const id of ids) {
      if (!findById<TestSuite>(SUITES, id)) continue;
      remove(SUITES, id);
      deleted.push(id);
      logAudit({ userId: req.session.userId!, username: req.session.username!, action: 'SUITE_DELETED', resourceType: 'suite', resourceId: id, details: 'bulk delete', ip: req.ip ?? null });
    }
    res.json({ deleted, count: deleted.length });
  });

  app.delete('/api/suites/:id', requireEditor, (req: Request, res: Response) => {
    remove(SUITES, req.params.id);
    logAudit({ userId: req.session.userId!, username: req.session.username!, action: 'SUITE_DELETED', resourceType: 'suite', resourceId: req.params.id, details: null, ip: req.ip ?? null });
    res.json({ success: true });
  });

  app.post('/api/suites/:id/clone', requireEditor, requireLicenseActive, (req: Request, res: Response) => {
    const original = findById<TestSuite>(SUITES, req.params.id);
    if (!original) { res.status(404).json({ error: 'Suite not found' }); return; }
    const { name } = req.body as { name?: string };
    if (!name || !name.trim()) { res.status(400).json({ error: 'name is required' }); return; }
    const now = new Date().toISOString();
    const clone: TestSuite = {
      id: uuidv4(),
      projectId: original.projectId,
      name: sanitizeInput(name.trim()),
      description: original.description,
      scriptIds: [...original.scriptIds],
      environmentId: original.environmentId,
      retries: original.retries,
      browsers: [...(original.browsers ?? ['chromium'])],
      beforeEachSteps: [...(original.beforeEachSteps ?? [])],
      afterEachSteps: [...(original.afterEachSteps ?? [])],
      fastMode: original.fastMode,
      fastModeSteps: [...(original.fastModeSteps ?? [])],
      overlayHandlers: [...(original.overlayHandlers ?? [])],
      flakinessOverrides: { ...(original.flakinessOverrides ?? {}) },
      createdBy: req.session.username!,
      createdAt: now,
      modifiedBy: req.session.username!,
      modifiedAt: now,
    };
    upsert(SUITES, clone);
    logAudit({ userId: req.session.userId!, username: req.session.username!, action: 'SUITE_CLONED', resourceType: 'suite', resourceId: clone.id, details: `Cloned from ${original.id}`, ip: req.ip ?? null });
    res.json({ success: true, id: clone.id, suite: clone });
  });

  app.post('/api/suites/:id/run', requireAuthOrApiKey, requireEditor, requireLicenseActive, async (req: Request, res: Response) => {
    const suite = findById<TestSuite>(SUITES, req.params.id);
    if (!suite) { res.status(404).json({ error: 'Not found' }); return; }

    const project = findById<Project>(PROJECTS, suite.projectId);
    if (!project) { res.status(400).json({ error: 'Project not found' }); return; }

    const allScripts = readAll<TestScript>(SCRIPTS);
    const scripts = suite.scriptIds
      .map(id => allScripts.find(s => s.id === id))
      .filter(Boolean) as TestScript[];
    if (!scripts.length) { res.status(400).json({ error: 'No scripts in suite' }); return; }

    const allFunctions = readAll<CommonFunction>(FUNCTIONS)
      .filter(f => f.projectId === suite.projectId || f.projectId === null);

    const envId = req.body.environmentId || suite.environmentId || null;
    const environment = envId
      ? (project.environments || []).find(e => e.id === envId) || null
      : (project.environments?.[0] || null);

    const runId = uuidv4();
    const startedAt = new Date().toISOString();

    let specPath: string;
    try {
      specPath = generateCodegenSpec({
        suiteName: suite.name, suiteId: suite.id, runId, scripts, project, environment,
        allFunctions, port: config.ui.port,
        beforeEachSteps: suite.beforeEachSteps ?? [],
        afterEachSteps: suite.afterEachSteps ?? [],
        fastMode: suite.fastMode ?? false,
        fastModeSteps: suite.fastModeSteps ?? [],
        overlayHandlers: suite.overlayHandlers ?? [],
      });
      logger.info(`[suite run] Codegen spec → ${specPath}`);
    } catch (err) {
      logger.error(`[suite run] Codegen generation failed: ${(err as Error).message}`);
      res.status(500).json({ error: 'Failed to generate spec file' });
      return;
    }

    const planId = `suite-${suite.id.slice(0, 8)}`;
    const planFile = path.join(config.paths.testPlans, `${planId}-plan.json`);
    const planMeta = {
      planId, source: 'suite', sourceRef: suite.id,
      suiteName: suite.name, projectName: project.name,
      appBaseURL: project.appUrl, createdAt: new Date().toISOString(),
      testCases: scripts.map(s => ({ id: s.id, title: s.title, priority: s.priority })),
    };
    // HARDENING (RCA 2026-07-24): the plan file is REPORTING METADATA only — it is not
    // required for execution (spawnRunWithSpec runs from specPath; nothing in the run
    // path reads this file). Previously this write was UNGUARDED: when the plan file was
    // locked by another process, writeFileSync threw EPERM and — being outside any
    // try/catch — crashed the ENTIRE Node server (exit 1) on every suite run. A metadata
    // write must never take down the server; on failure we log and let the run proceed.
    try {
      fs.mkdirSync(path.dirname(planFile), { recursive: true });
      fs.writeFileSync(planFile, JSON.stringify(planMeta, null, 2));
    } catch (planErr) {
      const code = (planErr as Error & { code?: string }).code ?? 'ERR';
      logger.warn(`[suite run] Plan metadata write skipped (${code}): ${(planErr as Error).message} — run continues`);
    }

    const VB: BrowserName[] = ['chromium', 'firefox', 'webkit'];
    const reqBrowsers = Array.isArray(req.body.browsers)
      ? req.body.browsers.filter((b: string): b is BrowserName => VB.includes(b as BrowserName))
      : [];
    const runBrowsers: BrowserName[] = reqBrowsers.length > 0 ? reqBrowsers : (suite.browsers?.length ? suite.browsers : ['chromium']);

    if (runBrowsers.length > 1) {
      const hasTestData = scripts.some(s => s.steps.some(step => step.valueMode === 'testdata'));
      if (hasTestData) {
        res.status(400).json({ error: 'Multi-browser execution is not supported when "Value Source" is "Test Data (Static)". Please select only one browser.' });
        return;
      }
    }

    const queuePosition = runQueue.length;
    const traceArg = (['on', 'retain-on-failure', 'off'].includes(req.body.traceMode) ? req.body.traceMode : 'on') as 'on' | 'retain-on-failure' | 'off';
    const record: RunRecord = {
      runId, planPath: planFile, planId, startedAt, specPath,
      status: queuePosition > 0 ? 'queued' : 'running',
      exitCode: null, output: [], tests: [], passed: 0, failed: 0, total: 0,
      projectId: project.id, projectName: project.name,
      suiteId: suite.id, suiteName: suite.name,
      environmentId: environment?.id || '', environmentName: environment?.name || '',
      executedBy: req.session.username ?? 'unknown',
      browsers: runBrowsers,
      scriptIds: scripts.map(s => s.id),
      traceMode: traceArg,
    };
    runs.set(runId, record);

    // Task 4.7: API pre-check before spawning Playwright tests
    if (suite.beforeAllApiCollectionId) {
      const apiCol = findStoreById<ApiCollection>(API_COLLECTIONS, suite.beforeAllApiCollectionId);
      const defaultEnvId = apiCol?.environmentId;
      const apiEnv = defaultEnvId ? findStoreById<ApiEnvironment>(API_ENVS, defaultEnvId) : null;
      if (apiCol && apiEnv) {
        try {
          const apiRunId = uuidv4();
          const apiResult = await runCollection(apiCol, apiEnv, apiRunId);
          if (suite.blockOnApiFailure !== false && apiResult.status === 'failed') {
            record.status = 'failed';
            record.output = [`[WARN] API pre-check failed (collection: ${apiCol.name})`];
            runs.set(runId, record);
            logAudit({ userId: req.session.userId!, username: req.session.username!, action: 'SUITE_RUN_BLOCKED_BY_API', resourceType: 'suite', resourceId: suite.id, details: suite.name, ip: req.ip ?? null });
            res.json({ runId, startedAt, queued: false, queuePosition: 0, blocked: true, reason: 'API pre-check failed' });
            return;
          }
        } catch (err) {
          logger.warn(`[suite run] API pre-check error (non-blocking): ${(err as Error).message}`);
        }
      }
    }

    const queuePos = activeRunCount >= MAX_CONCURRENT_RUNS ? runQueue.length + 1 : 0;

    // OLD: req.body.headed !== false — defaulted to headed:true when UI omits field → Firefox crashes (no desktop on server)
    enqueueRun(() => spawnRunWithSpec(record, specPath, req.body.headed === true, suite.retries ?? 0, runBrowsers, traceArg));

    logAudit({ userId: req.session.userId!, username: req.session.username!, action: 'SUITE_RUN', resourceType: 'suite', resourceId: suite.id, details: suite.name, ip: req.ip ?? null });
    res.json({ runId, startedAt, queued: queuePos > 0, queuePosition: queuePos });
  });
}