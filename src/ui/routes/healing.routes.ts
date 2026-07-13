import express, { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { readAll, upsert, findById, LOCATORS } from '../../data/store';
import type { Locator, HealingProposal } from '../../data/types';
// OLD (pre-WP-3): import { scoreCandidates, T3_AUTO_THRESHOLD } from '../../utils/healingEngine';
import { scoreCandidates, T3_AUTO_THRESHOLD, canonicalizeFrameChain } from '../../utils/healingEngine';
import type { DomCandidate } from '../../utils/healingEngine';
import { logger } from '../../utils/logger';
import { logAudit } from '../../auth/audit';
import { requireAuth, requireEditor } from '../../auth/middleware';
import { backfillScriptsAndFunctions } from '../helpers/run-spawner';
import { broadcast } from '../helpers/ws-broadcast';
import { config } from '../../framework/config';
import { runs } from '../helpers/state';
import { runT4Heal } from '../../utils/t4HealEngine';
import { attachDefectInfo } from '../helpers/run-spawner';
import { getLLMConfig, createLLMClient } from '../../utils/llmClient';

/** Deduplicate alternatives: remove any entry identical (selector+type) to the new primary,
 *  then remove any duplicates within the list itself.
 *  WP-3: identity now includes the canonical frameChain (frozen principle 6 — frameChain +
 *  shadowHostSelector + selector). shadowHostSelector is embedded in the selector string
 *  for shadow-css alternatives, so selector+type+frameChain covers the full triple.
 *  Entries without frameChain (pre-WP-3) canonicalize to '' — byte-identical to old keys. */
function dedupeAlts(alts: any[], primarySel: string, primaryType: string, primaryFrameChain?: string | null): any[] {
  // OLD (pre-WP-3): const seen = new Set([`${primaryType}::${primarySel}`]);
  const fcKey = (fc: any) => canonicalizeFrameChain(fc) ?? '';
  const seen = new Set([`${fcKey(primaryFrameChain)}||${primaryType}::${primarySel}`]);
  return alts.filter(a => {
    // OLD (pre-WP-3): const k = `${(a.selectorType ?? 'css')}::${a.selector}`;
    const k = `${fcKey(a.frameChain)}||${(a.selectorType ?? 'css')}::${a.selector}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function registerHealingRoutes(app: express.Application): void {
  // T3 Similarity heal endpoint
  // OLD: app.post('/api/heal', requireAuth — requireAuth removed: spec process has no session; T3/T4 fetch() gets 401
  app.post('/api/heal', (req: Request, res: Response) => {
    // OLD (pre-WP-3 winner type): winner?: { selector: string; selectorType: string; confidence: number }
    const { locatorId, source, winner, profile, candidates, stepOrder, keyword, runId, pageUrl } = req.body as { locatorId: string; source?: string; winner?: { selector: string; selectorType: string; confidence: number; frameChain?: string | null }; profile: any; candidates: DomCandidate[]; stepOrder: number; keyword: string; runId: string; pageUrl?: string };

    // T2 write-back: alternatives are user-trusted — promote winning alt to primary, no proposal needed
    if (source === 't2' && locatorId && winner?.selector) {
      const locEntry = readAll<Locator>(LOCATORS).find(l => l.id === locatorId);
      if (locEntry && winner.selector !== locEntry.selector) {
        // Skip write-back when winner is already the primary — nothing to promote, avoids duplicate alt entries
        // WP-3: demoted primary keeps its own frame scope; winner's frameChain (when the field is
        // PRESENT) is canonicalized at this persistence boundary. Absent field = pre-WP-3 caller →
        // frame handling byte-identical to before.
        const demoted = {
          selector: locEntry.selector, selectorType: locEntry.selectorType, confidence: 50,
          ...((locEntry as any).iframeSelector ? { frameChain: canonicalizeFrameChain((locEntry as any).iframeSelector) } : {}),
        };
        const winnerFc = winner.frameChain !== undefined ? canonicalizeFrameChain(winner.frameChain) : undefined;
        const existingAlts = (locEntry.alternatives ?? []).filter((a: any) =>
          !(a.selector === winner.selector && (a.selectorType ?? 'css') === (winner.selectorType ?? 'css')) &&
          !(a.selector === locEntry.selector && (a.selectorType ?? 'css') === locEntry.selectorType)
        );
        upsert(LOCATORS, {
          ...locEntry,
          selector: winner.selector,
          selectorType: winner.selectorType as Locator['selectorType'],
          // WP-3: promoted primary adopts the winner's frame scope only when the winner carried one
          ...(winnerFc !== undefined ? { iframeSelector: winnerFc } : {}),
          // OLD (pre-WP-3): alternatives: dedupeAlts([demoted, ...existingAlts], winner.selector, winner.selectorType ?? 'css').slice(0, 10),
          alternatives: dedupeAlts([demoted, ...existingAlts], winner.selector, winner.selectorType ?? 'css', winnerFc).slice(0, 10),
          healingStats: { healCount: (locEntry.healingStats?.healCount ?? 0) + 1, lastHealedAt: new Date().toISOString(), lastHealedFrom: locEntry.selector, lastHealedBy: 't2-auto' },
          updatedAt: new Date().toISOString(),
        });
        backfillScriptsAndFunctions(locatorId, locEntry.name, winner.selector, winner.selectorType);
        logger.info(`[heal] T2 write-back locator=${locatorId} promoted=${winner.selector} confidence=${winner.confidence}`);
        logAudit({ userId: null, username: 'auto-t2', action: 'LOCATOR_HEALED_T2', resourceType: 'locator', resourceId: locatorId, details: `promoted="${winner.selector}" from="${locEntry.selector}"`, ip: null });
      }
      res.json({ ok: true, source: 't2' });
      return;
    }

    if (!locatorId || !profile || !candidates?.length) { res.status(400).json({ error: 'locatorId, profile and candidates are required' }); return; }
    // Phase 0: pass the step keyword so type-incompatible candidates (e.g. FILL->button) are gated out.
    const ranked = scoreCandidates(profile, candidates, keyword);

    // ── Impl 2: Only bail when ZERO type-compatible candidates exist.
    // Previously, score < 1 also returned 404 which silently blocked T4.
    // Now: score = 0 still proceeds — T4 gets invoked even for very low scores.
    if (!ranked.length) {
      res.status(404).json({
        error: 'No suitable candidate found',
        reason: `No type-compatible candidate for keyword "${keyword}"`,
        triedTiers: ['T1', 'T2', 'T3'],
      });
      return;
    }

    const best = ranked[0];

    // ── Impl 1: Smart auto-apply — exact single-signal match bypasses the 75 threshold.
    // When placeholder, name, or testId matches exactly and the element tag matches the
    // recorded profile, the element IS the same field — no human review needed.
    // This fixes the core problem: standard inputs without aria-label/testId scored ~34%
    // (below threshold) and were silently dropped, even though the match was obvious.
    const exactSignalMatch = (
      (profile.placeholder && (best.breakdown as any).placeholder > 0 && best.candidate.tag === profile.tag) ||
      (profile.name        && (best.breakdown as any).name > 0        && best.candidate.tag === profile.tag) ||
      ((profile as any).id && (best.breakdown as any).id > 0          && best.candidate.tag === profile.tag) ||
      (profile.testId      && (best.breakdown as any).testId > 0)
    );
    const autoApply = best.score >= T3_AUTO_THRESHOLD || exactSignalMatch;
    if (exactSignalMatch && best.score < T3_AUTO_THRESHOLD) {
      logger.info(`[heal] T3 exact-signal-match override: locator=${locatorId} score=${best.score} → forcing auto-apply (placeholder=${!!profile.placeholder} name=${!!(profile as any).name})`);
    }

    const locEntry = readAll<Locator>(LOCATORS).find(l => l.id === locatorId);
    const proposalId = uuidv4();
    // WP-3: frame path of the winning candidate — canonicalized at this persistence boundary.
    // Field absent on the candidate (pre-WP-3 scanner output) → absent on the proposal too.
    const bestFc = best.candidate.frameChain !== undefined ? canonicalizeFrameChain(best.candidate.frameChain) : undefined;
    const proposal: HealingProposal = { id: proposalId, projectId: locEntry?.projectId ?? '', locatorId, locatorName: locEntry?.name ?? locatorId, scriptId: '', scriptTitle: '', stepOrder, oldSelector: locEntry?.selector ?? '', oldSelectorType: locEntry?.selectorType ?? 'css', newSelector: best.bestSelector, newSelectorType: best.bestType, confidence: best.score, healedAt: new Date().toISOString(), status: autoApply ? 'auto-applied' : 'pending-review', ...(bestFc !== undefined ? { frameChain: bestFc } : {}) };
    const proposalsDir = path.resolve('data', 'proposals');
    try { fs.mkdirSync(proposalsDir, { recursive: true }); fs.writeFileSync(path.join(proposalsDir, `${proposalId}.json`), JSON.stringify(proposal, null, 2)); } catch (err) { logger.warn(`[heal] Failed to write proposal: ${(err as Error).message}`); }
    if (autoApply && locEntry) {
      // WP-3: demoted primary keeps its own frame scope (see T2 branch rationale)
      const demoted = {
        selector: locEntry.selector, selectorType: locEntry.selectorType, confidence: 50,
        ...((locEntry as any).iframeSelector ? { frameChain: canonicalizeFrameChain((locEntry as any).iframeSelector) } : {}),
      };
      const existingAlts = (locEntry.alternatives ?? []).filter((a: any) =>
        !(a.selector === best.bestSelector && (a.selectorType ?? 'css') === (best.bestType ?? 'css')) &&
        !(a.selector === locEntry.selector && (a.selectorType ?? 'css') === locEntry.selectorType)
      );

      // ── Impl 3: Profile enrichment on heal.
      // Merge the winning candidate's stable attributes into the stored HealingProfile.
      // This self-improves old locators (recorded before v5 with empty name/placeholder/id)
      // so every successful heal makes T3 scoring more reliable for future heals.
      const currentProfile = locEntry.healingProfile ?? {} as any;
      const enrichedProfile = {
        ...currentProfile,
        // Only fill in fields that were missing (never overwrite existing profile data)
        name:        currentProfile.name        ?? best.candidate.name        ?? null,
        id:          currentProfile.id          ?? (best.candidate.id && !/^\d+$/.test(best.candidate.id) ? best.candidate.id : null),
        type:        currentProfile.type        ?? best.candidate.tag === 'input' ? (best.candidate as any).type ?? null : null,
        placeholder: currentProfile.placeholder ?? best.candidate.placeholder  ?? null,
        testId:      currentProfile.testId      ?? best.candidate.testId       ?? null,
        ariaLabel:   currentProfile.ariaLabel   ?? best.candidate.ariaLabel    ?? null,
        classes:     (currentProfile.classes?.length ? currentProfile.classes : best.candidate.classes) ?? [],
        parentTag:   currentProfile.parentTag   ?? best.candidate.parentTag    ?? null,
      };

      upsert(LOCATORS, {
        ...locEntry,
        selector:     best.bestSelector,
        selectorType: best.bestType as Locator['selectorType'],
        // WP-3: primary adopts the winning candidate's frame scope only when the scanner
        // provided the field (bestFc undefined = pre-WP-3 candidates → byte-identical behavior)
        ...(bestFc !== undefined ? { iframeSelector: bestFc } : {}),
        // OLD (pre-WP-3): alternatives: dedupeAlts([demoted, ...existingAlts], best.bestSelector, best.bestType ?? 'css').slice(0, 10),
        alternatives: dedupeAlts([demoted, ...existingAlts], best.bestSelector, best.bestType ?? 'css', bestFc).slice(0, 10),
        healingProfile: enrichedProfile,
        healingStats: { healCount: (locEntry.healingStats?.healCount ?? 0) + 1, lastHealedAt: new Date().toISOString(), lastHealedFrom: locEntry.selector, lastHealedBy: 'auto' },
        updatedAt: new Date().toISOString(),
      });
      backfillScriptsAndFunctions(locatorId, locEntry.name, best.bestSelector, best.bestType);
    }
    logger.info(`[heal] T3 locator=${locatorId} score=${best.score} auto=${autoApply} selector=${best.bestSelector}`);
    // OLD (pre-WP-3): res.json({ selector: best.bestSelector, selectorType: best.bestType, score: best.score, autoApplied: autoApply, proposalId, breakdown: best.breakdown });
    res.json({ selector: best.bestSelector, selectorType: best.bestType, score: best.score, autoApplied: autoApply, proposalId, breakdown: best.breakdown, ...(bestFc !== undefined ? { frameChain: bestFc } : {}) });

    // T4-LLM: fires whenever T3 could not auto-apply (score < 75 OR exact-signal-match already applied).
    // Impl 2: T4 now also fires when score = 0 (previously blocked by the < 1 gate).
    // Pass ALL ranked candidates (not just top 3) when score is very low so LLM has full context.
    if (!autoApply) {
      const t4Candidates = best.score < 20 ? ranked : ranked.slice(0, 3);
      setImmediate(() => {
        runT4Heal({
          locatorId,
          projectId:       locEntry?.projectId ?? '',
          profile,
          candidates:      t4Candidates,
          keyword,
          pageKey:         locEntry?.pageKey ?? null,
          currentUrl:      pageUrl ?? '',
          stepOrder,
          locatorName:     locEntry?.name ?? locatorId,
          oldSelector:     locEntry?.selector ?? '',
          oldSelectorType: locEntry?.selectorType ?? 'css',
        }).catch(() => {/* already logged inside runT4Heal */});
      });
    }
  });

  // Healing Proposals
  app.get('/api/proposals', requireAuth, (req: Request, res: Response) => {
    const { projectId, status } = req.query as { projectId?: string; status?: string };
    const proposalsDir = path.resolve('data', 'proposals');
    if (!fs.existsSync(proposalsDir)) { res.json([]); return; }
    const proposals: HealingProposal[] = [];
    for (const f of fs.readdirSync(proposalsDir)) { if (!f.endsWith('.json')) continue; try { proposals.push(JSON.parse(fs.readFileSync(path.join(proposalsDir, f), 'utf-8'))); } catch { /* skip */ } }
    let result = proposals;
    if (projectId) result = result.filter(p => p.projectId === projectId);
    if (status) result = result.filter(p => p.status === status);
    result.sort((a, b) => b.healedAt.localeCompare(a.healedAt));
    res.json(result);
  });

  app.post('/api/proposals/:id/review', requireAuth, (req: Request, res: Response) => {
    const { id } = req.params;
    const { action } = req.body as { action: 'approved' | 'approved-temporary' | 'rejected' };
    const user = req.session as any;
    if (!['approved', 'approved-temporary', 'rejected'].includes(action)) { res.status(400).json({ error: 'action must be approved, approved-temporary, or rejected' }); return; }
    const filePath = path.resolve('data', 'proposals', `${id}.json`);
    if (!fs.existsSync(filePath)) { res.status(404).json({ error: 'Proposal not found' }); return; }
    try {
      const proposal: HealingProposal = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      proposal.status = action; proposal.reviewedBy = user?.username ?? 'unknown'; proposal.reviewedAt = new Date().toISOString();
      fs.writeFileSync(filePath, JSON.stringify(proposal, null, 2));
      const locEntry = readAll<Locator>(LOCATORS).find(l => l.id === proposal.locatorId);
      if (action === 'approved' && locEntry) {
        const demoted = { selector: locEntry.selector, selectorType: locEntry.selectorType, confidence: 50 };
        const existingAlts = (locEntry.alternatives ?? []).filter((a: any) =>
          !(a.selector === proposal.newSelector && (a.selectorType ?? 'css') === (proposal.newSelectorType ?? 'css')) &&
          !(a.selector === locEntry.selector && (a.selectorType ?? 'css') === locEntry.selectorType)
        );
        upsert(LOCATORS, { ...locEntry, selector: proposal.newSelector, selectorType: proposal.newSelectorType as Locator['selectorType'], alternatives: dedupeAlts([demoted, ...existingAlts], proposal.newSelector, proposal.newSelectorType ?? 'css').slice(0, 10), healingStats: { healCount: (locEntry.healingStats?.healCount ?? 0) + 1, lastHealedAt: proposal.reviewedAt!, lastHealedFrom: proposal.oldSelector, lastHealedBy: 'approved' }, updatedAt: new Date().toISOString() });
        backfillScriptsAndFunctions(locEntry.id, locEntry.name, proposal.newSelector, proposal.newSelectorType);
      } else if (action === 'approved-temporary' && locEntry) {
        const newAlt = { selector: proposal.newSelector, selectorType: proposal.newSelectorType, confidence: proposal.confidence };
        const existingAlts = (locEntry.alternatives ?? []).filter((a: any) => a.selector !== proposal.newSelector);
        upsert(LOCATORS, { ...locEntry, alternatives: [newAlt, ...existingAlts].slice(0, 10), healingStats: { healCount: (locEntry.healingStats?.healCount ?? 0) + 1, lastHealedAt: proposal.reviewedAt!, lastHealedFrom: proposal.oldSelector, lastHealedBy: 'approved' }, updatedAt: new Date().toISOString() });
      }
      res.json({ ok: true, proposal });
    } catch (err) { res.status(500).json({ error: (err as Error).message }); }
  });

  // T4 Human Review Queue
  app.get('/api/debug/heal-pending', requireAuth, (req: Request, res: Response) => {
    const { runId } = req.query as { runId?: string };
    if (!runId) { res.json(null); return; }
    const healFile = path.join(config.paths.testResults, runId, 'pending-heal.json');
    if (!fs.existsSync(healFile)) { res.json(null); return; }
    try { res.json(JSON.parse(fs.readFileSync(healFile, 'utf-8'))); } catch { res.json(null); }
  });

  app.post('/api/debug/heal-respond', requireAuth, (req: Request, res: Response) => {
    const { runId, action, selector, selectorType, locatorId, stepOrder, keyword, oldSelector, oldSelectorType, score, projectId } = req.body as { runId: string; action: 'approve' | 'reject'; selector?: string; selectorType?: string; locatorId?: string; stepOrder?: number; keyword?: string; oldSelector?: string; oldSelectorType?: string; score?: number; projectId?: string };
    if (!runId || !action) { res.status(400).json({ error: 'runId and action required' }); return; }
    const responseFile = path.join(config.paths.testResults, runId, 'heal-response.json');
    const payload = { action, selector: selector || null, selectorType: selectorType || 'css' };
    try { fs.writeFileSync(responseFile, JSON.stringify(payload)); } catch (err) { res.status(500).json({ error: `Failed to write heal response: ${(err as Error).message}` }); return; }
    if (action === 'approve' && selector && locatorId) {
      const user = (req.session as any)?.username ?? 'unknown';
      const now = new Date().toISOString();
      const proposalId = uuidv4();
      const locEntry = readAll<Locator>(LOCATORS).find(l => l.id === locatorId);
      const proposal: HealingProposal = { id: proposalId, projectId: projectId ?? locEntry?.projectId ?? '', locatorId, locatorName: locEntry?.name ?? locatorId, scriptId: '', scriptTitle: '', stepOrder: stepOrder ?? 0, oldSelector: oldSelector ?? locEntry?.selector ?? '', oldSelectorType: oldSelectorType ?? locEntry?.selectorType ?? 'css', newSelector: selector, newSelectorType: selectorType ?? 'css', confidence: score ?? 0, healedAt: now, status: 'approved', reviewedBy: user, reviewedAt: now };
      const proposalsDir = path.resolve('data', 'proposals');
      try { fs.mkdirSync(proposalsDir, { recursive: true }); fs.writeFileSync(path.join(proposalsDir, `${proposalId}.json`), JSON.stringify(proposal, null, 2)); } catch (err) { logger.warn(`[heal-respond] Failed to write proposal: ${(err as Error).message}`); }
      if (locEntry) {
        const newAlt = { selector, selectorType: selectorType ?? 'css', confidence: score ?? 0 };
        const existing = locEntry.alternatives ?? [];
        const deduped = existing.filter((a: { selector: string }) => a.selector !== selector);
        deduped.unshift(newAlt);
        upsert(LOCATORS, { ...locEntry, alternatives: deduped.slice(0, 10), healingStats: { healCount: (locEntry.healingStats?.healCount ?? 0) + 1, lastHealedAt: now, lastHealedFrom: oldSelector ?? locEntry.selector, lastHealedBy: 'approved' } });
        logger.info(`[heal-respond] T4 approved locator=${locatorId} newSelector=${selector}`);
      }
    }
    res.json({ ok: true });
  });

  // ── T3 LLM Heal endpoint — called by generated specs when T2 fails ───────────
  // Body: { locatorId, profile, snapshot, keyword, stepOrder, runId, oldSelector, oldSelectorType, currentUrl }
  app.post('/api/heal-t3', async (req: Request, res: Response) => {
    const { locatorId, profile, snapshot, keyword, stepOrder, runId, oldSelector, oldSelectorType, currentUrl } = req.body as {
      locatorId: string; profile: any; snapshot: string; keyword: string;
      stepOrder?: number; runId?: string; oldSelector?: string; oldSelectorType?: string; currentUrl?: string;
    };
    if (!locatorId || !profile || !snapshot) { res.status(400).json({ error: 'locatorId, profile and snapshot required' }); return; }

    const cfg = getLLMConfig();
    if (!cfg) { res.status(503).json({ error: 'T3 LLM healing not configured or disabled' }); return; }

    const locEntry = readAll<Locator>(LOCATORS).find(l => l.id === locatorId);

    // ── Page-mismatch guard ───────────────────────────────────────────────────
    // If the test is on a completely different page than where this element lives,
    // LLM cannot heal it — the element simply isn't in the DOM. Return an explicit
    // page_mismatch error so the spec can surface a clear "missing navigation step"
    // failure instead of a misleading timeout after a hallucinated selector.
    if (currentUrl && locEntry?.pageKey) {
      try {
        const currentPath  = new URL(currentUrl).pathname.replace(/\/$/, '');
        const expectedPath = new URL(
          locEntry.pageKey.startsWith('http') ? locEntry.pageKey : `https://${locEntry.pageKey}`
        ).pathname.replace(/\/$/, '');
        if (currentPath !== expectedPath) {
          logger.warn(`[heal-t3] PAGE_MISMATCH locator=${locatorId} currentPath=${currentPath} expectedPath=${expectedPath}`);
          res.json({
            selector: null,
            selectorType: null,
            confidence: 0,
            tier: 'T3-LLM',
            error: 'page_mismatch',
            reasoning: `Element belongs to page "${expectedPath}" but test is currently on "${currentPath}". A navigation step is missing in the script — T3 cannot heal a locator that is not in the current DOM.`,
          });
          return;
        }
      } catch { /* URL parse error — proceed normally */ }
    }

    const pageLine = currentUrl ? `\nCURRENT PAGE URL: ${currentUrl}` : '';
    const expectedPageLine = locEntry?.pageKey ? `\nELEMENT'S RECORDED PAGE: ${locEntry.pageKey}` : '';

    const prompt = `You are a Playwright test automation expert performing self-healing.

A locator has FAILED. The original broken selector was: "${oldSelector || ''}" (type: ${oldSelectorType || 'css'})
Action being performed: ${keyword}${pageLine}${expectedPageLine}

ELEMENT PROFILE (captured at record time):
- tag: ${profile.tag ?? 'unknown'}
- placeholder: ${profile.placeholder ?? 'null'}
- name attr: ${profile.name ?? 'null'}
- id attr: ${profile.id ?? 'null'}
- ariaLabel: ${profile.ariaLabel ?? 'null'}
- role: ${profile.role ?? 'null'}
- text content: ${profile.text ?? 'null'}
- type attr: ${profile.type ?? 'null'}
- parentTag: ${profile.parentTag ?? 'null'}
- siblingIndex: ${profile.siblingIndex ?? 'null'} (0-based position among same-tag siblings)

LIVE PAGE DOM SNAPSHOT:
${snapshot}

Find the element that EXACTLY matches this profile. Return a selector unique to exactly 1 element.
If the element is NOT present in the DOM snapshot, respond with confidence 0 and explain why.

Respond ONLY with JSON (no markdown):
{"selector":"<value>","selectorType":"<css|xpath|placeholder|label|text|role|id|name|nth>","confidence":<0-100>,"reasoning":"<one sentence>"}

Rules:
- placeholder → exact placeholder text e.g. "Enter email"
- label       → exact label text e.g. "Country"
- text        → exact visible text
- role        → "roleName:accessibleName" e.g. "button:Submit"
- id          → id value without # e.g. "myId"
- name        → name attribute value only e.g. "email"
- nth         → "cssSelector:index" (0-based) e.g. "input.form-control:1"
- css         → full CSS with double quotes e.g. input[name="email"]
- xpath       → full XPath

Priority: id (stable, non-dynamic) > placeholder > label > role > name > nth > css > xpath
If element has a stable id — use it directly.
If multiple elements share same placeholder/name — use nth with the siblingIndex from profile.`;

    try {
      const client = createLLMClient(cfg);
      const completion = await client.chat.completions.create({
        model:       cfg.model,
        messages:    [{ role: 'user', content: prompt }],
        max_tokens:  300,
        temperature: 0,
      });
      const raw     = completion.choices[0]?.message?.content?.trim() ?? '';
      const cleaned = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '').trim();
      const result  = JSON.parse(cleaned);

      logger.info(`[heal-t3] locator=${locatorId} healed=${result.selector} type=${result.selectorType} conf=${result.confidence}`);
      res.json({ selector: result.selector, selectorType: result.selectorType, confidence: result.confidence, reasoning: result.reasoning, tier: 'T3-LLM' });
    } catch (err: any) {
      logger.warn(`[heal-t3] LLM error locator=${locatorId}: ${err.message?.slice(0, 120)}`);
      res.status(502).json({ error: 'LLM call failed', detail: err.message?.slice(0, 120) });
    }
  });

  // ── Test LLM connection from Admin Settings ───────────────────────────────────
  app.post('/api/admin/settings/test-llm', requireAuth, async (req: Request, res: Response) => {
    const cfg = getLLMConfig();
    if (!cfg) { res.status(400).json({ ok: false, error: 'T3 LLM healing is disabled or not configured. Enable it and save settings first.' }); return; }
    try {
      const client = createLLMClient(cfg);
      const result = await client.chat.completions.create({
        model:    cfg.model,
        messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
        max_tokens: 10,
      });
      const reply = result.choices[0]?.message?.content?.trim() ?? '';
      res.json({ ok: true, model: cfg.model, provider: cfg.provider, reply });
    } catch (err: any) {
      res.status(502).json({ ok: false, error: err.message?.slice(0, 200) });
    }
  });

  // ── Fetch available models from configured provider ───────────────────────────
  // Returns model list from /models endpoint — works for Groq, OpenRouter, OpenAI-compatible.
  // Body: { provider, apiKey, baseUrl } — uses request body so UI can call before saving.
  app.post('/api/admin/settings/llm-models', requireAuth, async (req: Request, res: Response) => {
    const body = req.body as { provider?: string; apiKey?: string; baseUrl?: string };
    // Fall back to saved config if apiKey not supplied (field left blank = "keep saved key")
    const savedCfg = getLLMConfig();
    const provider = body.provider || savedCfg?.provider || '';
    const apiKey   = body.apiKey?.trim() || savedCfg?.apiKey || '';
    const baseUrl  = body.baseUrl?.trim() || savedCfg?.baseURL || '';
    if (!apiKey) { res.status(400).json({ error: 'No API key found — please enter and save your API key first.' }); return; }

    // Anthropic has no /models listing endpoint — return curated list
    if (provider === 'anthropic') {
      return res.json({ models: [
        { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (fast, cheap)' },
        { id: 'claude-sonnet-5',           label: 'Claude Sonnet 5 (balanced)' },
        { id: 'claude-opus-4-8',           label: 'Claude Opus 4.8 (most capable)' },
      ]});
    }
    // Ollama — call local /api/tags
    if (provider === 'ollama') {
      try {
        const base = (baseUrl || 'http://localhost:11434').replace(/\/v1\/?$/, '');
        const r = await fetch(`${base}/api/tags`);
        if (!r.ok) { res.status(502).json({ error: `Ollama /api/tags returned ${r.status}` }); return; }
        const data: any = await r.json();
        const models = (data.models ?? []).map((m: any) => ({ id: m.name, label: m.name }));
        return res.json({ models });
      } catch (e: any) { res.status(502).json({ error: e.message }); return; }
    }

    // OpenAI-compatible: call GET /models
    try {
      const cfg = getLLMConfig();
      const resolvedBase = baseUrl || cfg?.baseURL || '';
      const client = createLLMClient({ enabled: true, provider: provider || 'compatible', model: '', apiKey, baseURL: resolvedBase, timeoutMs: 15000 });
      const list = await client.models.list();
      const raw: any[] = list.data ?? [];

      // For OpenRouter — filter to free models or models the user can access
      // OpenRouter marks free models with :free suffix or pricing.prompt === "0"
      const models = raw.map((m: any) => {
        const isFree = m.id?.endsWith(':free') || (m.pricing?.prompt === '0') || (m.pricing?.prompt === 0);
        const label  = isFree ? `${m.id} (free)` : (m.id ?? m.name ?? '');
        return { id: m.id, label };
      }).sort((a: any, b: any) => {
        // Free models first
        const aFree = a.label.includes('(free)') ? 0 : 1;
        const bFree = b.label.includes('(free)') ? 0 : 1;
        return aFree - bFree || a.id.localeCompare(b.id);
      });

      res.json({ models: models.slice(0, 200) });
    } catch (err: any) {
      res.status(502).json({ error: err.message?.slice(0, 200) });
    }
  });
}