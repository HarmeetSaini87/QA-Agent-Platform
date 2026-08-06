/**
 * w0-baseline.ts — W0 Operational Qualification measurement harness.
 *
 * Runs the REAL resolver pipeline (3A collect → 3B score → 3C decide) over every
 * signal-bearing locator in data/locators.json and reports the decision distribution,
 * winning candidate sources, and score histogram.
 *
 * Same call sequence as ResolutionCoordinator.evaluateElement(), minus the page and the
 * telemetry emitter — the pipeline is pure, so the numbers are identical to what Shadow
 * Mode produces at runtime, without needing a browser, a server or a test run.
 *
 * READ-ONLY. No writes, no network, no browser. Safe to run at any time.
 *
 *   npx tsx tools/w0-baseline.ts            # human-readable report
 *   npx tsx tools/w0-baseline.ts --json     # machine-readable, for the evidence package
 *
 * W0 rule: this measures, it never tunes. If a change to scoring weights or decision
 * thresholds is ever made, re-run this FIRST to capture the before, and again after —
 * a baseline is only evidence if it exists on both sides of the change.
 *
 * Scope caveat, and it belongs in any report built from this: only locators that carry
 * `signals` are evaluated. That is a subset of the store, and it reflects what the
 * recorder happened to capture — not a complete picture of the corpus.
 */
import * as fs from 'fs';
import { collectCandidates }                    from '../src/utils/candidateCollector';
import { evaluateEvidence, DefaultScorePolicy } from '../src/utils/evidenceEvaluator';
import { decide, DefaultDecisionPolicy }        from '../src/utils/decisionEngine';

const JSON_OUT = process.argv.includes('--json');
const LOCATORS = 'data/locators.json';

function main(): void {
  const raw = fs.readFileSync(LOCATORS, 'utf-8').replace(/^﻿/, '');
  const all: any[] = JSON.parse(raw);
  const withSignals = all.filter(l => l.signals);

  const byStatus: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  const buckets: Record<string, number>  = { '0': 0, '1-39': 0, '40-69': 0, '70+': 0 };
  const rows: any[] = [];

  for (const rec of withSignals) {
    const ctx: any = {
      primarySelector: rec.selector,
      selectorType:    rec.selectorType,
      signals:         rec.signals ?? null,
      pageKey:         rec.pageKey ?? null,
      eventType:       'CLICK',
    };
    const { candidates }         = collectCandidates(ctx);
    const { candidates: scored } = evaluateEvidence(candidates as any, ctx, DefaultScorePolicy);
    const decision               = decide(scored as any, DefaultDecisionPolicy);

    const top = [...(scored as any[])].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
    byStatus[decision.status] = (byStatus[decision.status] ?? 0) + 1;
    if (top) bySource[top.source] = (bySource[top.source] ?? 0) + 1;

    const s = top?.score ?? 0;
    if (s === 0) buckets['0']++;
    else if (s < 40) buckets['1-39']++;
    else if (s < 70) buckets['40-69']++;
    else buckets['70+']++;

    rows.push({
      locatorId:   rec.id,
      name:        rec.name,
      pageKey:     rec.pageKey ?? null,
      candidates:  scored.length,
      topScore:    top?.score ?? null,
      topSource:   top?.source ?? null,
      status:      decision.status,
      signalKeys:  Object.keys(rec.signals ?? {}),
    });
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({
      generatedAt:      new Date().toISOString(),
      totalLocators:    all.length,
      signalBearing:    withSignals.length,
      decisionPolicy:   DefaultDecisionPolicy,
      decisions:        byStatus,
      winnerSources:    bySource,
      scoreHistogram:   buckets,
      rows,
    }, null, 2));
    return;
  }

  console.log(`locators in store       : ${all.length}`);
  console.log(`signal-bearing (scored) : ${withSignals.length}`);
  console.log(`\npolicy: winnerThreshold=${(DefaultDecisionPolicy as any).winnerThreshold}` +
              `  ambiguityMargin=${(DefaultDecisionPolicy as any).ambiguityMargin}` +
              `  singleCandidateShortcut=${(DefaultDecisionPolicy as any).allowSingleCandidateShortcut}`);

  console.log('\n=== decision distribution ===');
  for (const [k, v] of Object.entries(byStatus)) console.log(`  ${k.padEnd(24)} ${v}`);

  console.log('\n=== winning candidate source ===');
  for (const [k, v] of Object.entries(bySource)) console.log(`  ${k.padEnd(24)} ${v}`);

  console.log('\n=== top-candidate score histogram ===');
  for (const [k, v] of Object.entries(buckets)) console.log(`  ${k.padEnd(8)} ${v}`);

  console.log('\n=== per locator ===');
  for (const r of rows) {
    console.log(`  ${String(r.name).slice(0, 29).padEnd(30)} cands=${String(r.candidates).padEnd(2)}` +
                ` top=${String(r.topScore).padEnd(5)} src=${String(r.topSource).padEnd(14)}` +
                ` ${String(r.status).padEnd(22)} [${r.signalKeys.join(',')}]`);
  }
}

main();
