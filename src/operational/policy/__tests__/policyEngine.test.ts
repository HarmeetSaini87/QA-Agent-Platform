/**
 * policyEngine.test.ts — Operational Platform (WP-O9)
 *
 * Qualification for the Policy Engine skeleton (evaluate -> decision, NO rules).
 * Reuses the Resolver ADR-005 pattern: pure evaluate, priority-ordered registry,
 * isolated rule failures, cite-your-basis invariant, empty registry -> NO_OP.
 *
 *   PE-1xx  empty registry -> well-formed NO_OP
 *   PE-2xx  makePolicyContext wraps the index read-only
 *   PE-3xx  registered rules propose + aggregate, priority-ordered
 *   PE-4xx  cite-your-basis invariant (no basis -> dropped)
 *   PE-5xx  rule failure is isolated, counted, non-fatal
 *   PE-6xx  determinism + purity (no context mutation, no I/O)
 */
import { describe, it, expect, vi } from 'vitest';
import { buildOperationalIndex } from '../../index/indexBuilder';
import { makeOperationalEnvelope } from '../../operationalEnvelopeFactory';
import type { OperationalEnvelope, OperationalProducer } from '../../types/operationalEnvelope';
import { evaluatePolicies, makePolicyContext } from '../policyEngine';
import { POLICY_RULES } from '../policyRules';
import {
  POLICY_SCHEMA_VERSION,
  type PolicyContext,
  type PolicyDecision,
  type PolicyRule,
} from '../policyTypes';

const T0 = Date.UTC(2026, 6, 16, 10, 0, 0);

function env(over: Partial<OperationalEnvelope> = {}): OperationalEnvelope {
  return makeOperationalEnvelope({
    producer:        (over.producer ?? 'healing') as OperationalProducer,
    producerVersion: 1,
    locatorId:       over.locatorId ?? 'loc-1',
    operationId:     over.operationId !== undefined ? over.operationId : 'run-1',
    stepId:          over.stepId      !== undefined ? over.stepId      : 'step-1',
    pageKey:         over.pageKey     !== undefined ? over.pageKey     : '/checkout',
    occurredAt:      over.occurredAt ?? T0,
    payload:         over.payload ?? { note: 'x' },
  });
}

function emptyContext(): PolicyContext {
  return makePolicyContext(buildOperationalIndex([]));
}

/** A rule that always proposes one valid, cited decision. */
function fixedRule(name: string, priority: number, kind = 'test-decision'): PolicyRule {
  return {
    name,
    priority,
    evaluate(): PolicyDecision[] {
      return [{
        schemaVersion: POLICY_SCHEMA_VERSION,
        ruleName:      name,
        kind,
        basis:         ['loc-1'],
        explanation:   'fixture decision',
      }];
    },
  };
}

describe('policyEngine (WP-O9)', () => {
  // ── PE-1xx: empty registry ────────────────────────────────────────────────
  it('PE-101: the shipped registry is empty (skeleton, no rules yet)', () => {
    expect(POLICY_RULES).toEqual([]);
  });

  it('PE-102: empty registry -> well-formed NO_OP, never a throw', () => {
    const out = evaluatePolicies(emptyContext(), []);
    expect(out.outcome).toBe('NO_OP');
    expect(out.decisions).toEqual([]);
    expect(out.meta).toEqual({
      rulesEvaluated: 0, rulesFailed: 0, decisionsProposed: 0, decisionsDropped: 0,
    });
    expect(out.explanation).toContain('No policy decisions');
  });

  it('PE-103: default rules argument resolves to POLICY_RULES -> NO_OP', () => {
    const out = evaluatePolicies(emptyContext());
    expect(out.outcome).toBe('NO_OP');
    expect(out.meta.rulesEvaluated).toBe(POLICY_RULES.length);
  });

  // ── PE-2xx: context builder ───────────────────────────────────────────────
  it('PE-201: makePolicyContext exposes index + a snapshot of its events', () => {
    const index = buildOperationalIndex([env({ locatorId: 'loc-A' }), env({ locatorId: 'loc-B' })]);
    const ctx = makePolicyContext(index);
    expect(ctx.index).toBe(index);
    expect(ctx.events).toHaveLength(2);
    expect(ctx.events.map(e => e.locatorId).sort()).toEqual(['loc-A', 'loc-B']);
  });

  // ── PE-3xx: rules propose + aggregate ─────────────────────────────────────
  it('PE-301: a registered rule proposes a decision -> DECISIONS_PROPOSED', () => {
    const out = evaluatePolicies(emptyContext(), [fixedRule('R1', 100)]);
    expect(out.outcome).toBe('DECISIONS_PROPOSED');
    expect(out.decisions).toHaveLength(1);
    expect(out.decisions[0].ruleName).toBe('R1');
    expect(out.meta).toMatchObject({ rulesEvaluated: 1, decisionsProposed: 1, decisionsDropped: 0 });
  });

  it('PE-302: decisions are ordered by rule priority (highest first)', () => {
    const out = evaluatePolicies(emptyContext(), [
      fixedRule('low', 10),
      fixedRule('high', 100),
      fixedRule('mid', 50),
    ]);
    expect(out.decisions.map(d => d.ruleName)).toEqual(['high', 'mid', 'low']);
  });

  // ── PE-4xx: cite-your-basis invariant ─────────────────────────────────────
  it('PE-401: a decision with no basis is dropped and counted', () => {
    const noBasis: PolicyRule = {
      name: 'NB', priority: 100,
      evaluate: () => [{
        schemaVersion: POLICY_SCHEMA_VERSION,
        ruleName: 'NB', kind: 'uncited', basis: [], explanation: 'no basis',
      }],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = evaluatePolicies(emptyContext(), [noBasis]);
    warn.mockRestore();
    expect(out.decisions).toEqual([]);
    expect(out.outcome).toBe('NO_OP');
    expect(out.meta.decisionsDropped).toBe(1);
  });

  // ── PE-5xx: failure isolation ─────────────────────────────────────────────
  it('PE-501: a throwing rule is isolated; other rules still run', () => {
    const boom: PolicyRule = {
      name: 'boom', priority: 100,
      evaluate: () => { throw new Error('kaboom'); },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = evaluatePolicies(emptyContext(), [boom, fixedRule('ok', 50)]);
    warn.mockRestore();
    expect(out.meta.rulesFailed).toBe(1);
    expect(out.decisions.map(d => d.ruleName)).toEqual(['ok']);
    expect(out.outcome).toBe('DECISIONS_PROPOSED');
  });

  // ── PE-6xx: determinism + purity ──────────────────────────────────────────
  it('PE-601: identical input yields identical output (deterministic)', () => {
    const rules = [fixedRule('a', 50), fixedRule('b', 100)];
    const ctx = emptyContext();
    expect(evaluatePolicies(ctx, rules)).toEqual(evaluatePolicies(ctx, rules));
  });

  it('PE-602: evaluate mutates neither the context nor the rules array', () => {
    const index = buildOperationalIndex([env(), env({ locatorId: 'loc-2' })]);
    const ctx = makePolicyContext(index);
    const eventsBefore = ctx.events.length;
    const rules = [fixedRule('a', 10), fixedRule('b', 100)];
    const rulesOrderBefore = rules.map(r => r.name);

    evaluatePolicies(ctx, rules);

    expect(ctx.events).toHaveLength(eventsBefore);
    expect(index.size).toBe(2);            // index untouched
    expect(rules.map(r => r.name)).toEqual(rulesOrderBefore); // caller array not reordered
  });
});
