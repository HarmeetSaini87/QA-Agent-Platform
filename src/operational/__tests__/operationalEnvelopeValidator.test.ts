/**
 * operationalEnvelopeValidator.test.ts — Operational Platform WP-O1
 *
 * The dataset-acceptance gate. Tests the frozen PR-3 envelope contract, with the
 * Operational Correlation Law (locatorId mandatory) front and center.
 *
 *   OE-1xx  valid envelopes accepted (healing / resolver / widget)
 *   OE-2xx  Operational Correlation Law — locatorId is inviolable
 *   OE-3xx  UUID v7 identity (OQ-1)
 *   OE-4xx  correlation scope fields + operationId nullability (OQ-3)
 *   OE-5xx  canonical timestamps (occurredAt / persistedAt)
 *   OE-6xx  envelope/producer/version + payload
 *   OE-7xx  dataset validation (PR-4 "0 schema violations")
 */
import { describe, it, expect } from 'vitest';
import {
  validateOperationalEnvelope,
  validateOperationalDataset,
} from '../operationalEnvelopeValidator';
import { OPERATIONAL_ENVELOPE_VERSION } from '../types/operationalEnvelope';

// A canonical valid envelope (play-time, healing).
function validEnvelope(over: Record<string, unknown> = {}) {
  return {
    envelopeVersion: OPERATIONAL_ENVELOPE_VERSION,
    eventId:         '018f1a2b-3c4d-7e5f-8a9b-0c1d2e3f4a5b', // UUID v7
    producer:        'healing',
    producerVersion: 1,
    locatorId:       'loc-123',
    operationId:     'run-abc',
    stepId:          'step-1',
    pageKey:         'https://app.test/page',
    occurredAt:      1_700_000_000_000,
    persistedAt:     1_700_000_000_050,
    payload:         { tier: 'T2' },
    ...over,
  };
}

// ── OE-1xx: valid envelopes ───────────────────────────────────────────────────

describe('OE-1xx valid envelopes accepted', () => {
  it('OE-101: canonical healing envelope is valid', () => {
    expect(validateOperationalEnvelope(validEnvelope())).toEqual({ valid: true, errors: [] });
  });

  it('OE-102: resolver envelope (play-time) is valid', () => {
    const r = validateOperationalEnvelope(validEnvelope({ producer: 'resolver', payload: { decision: 'RESOLVED' } }));
    expect(r.valid).toBe(true);
  });

  it('OE-103: widget envelope (record-time → operationId & stepId null) is valid', () => {
    const r = validateOperationalEnvelope(validEnvelope({
      producer: 'widget', operationId: null, stepId: null, payload: { widgetType: 'TOGGLE' },
    }));
    expect(r.valid).toBe(true);
  });
});

// ── OE-2xx: Operational Correlation Law ───────────────────────────────────────

describe('OE-2xx Operational Correlation Law — locatorId is inviolable', () => {
  it('OE-201: missing locatorId is rejected', () => {
    const r = validateOperationalEnvelope(validEnvelope({ locatorId: undefined }));
    expect(r.valid).toBe(false);
    expect(r.errors.join()).toMatch(/locatorId.*Correlation Law/);
  });

  it('OE-202: empty/whitespace locatorId is rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ locatorId: '' })).valid).toBe(false);
    expect(validateOperationalEnvelope(validEnvelope({ locatorId: '   ' })).valid).toBe(false);
  });

  it('OE-203: non-string locatorId is rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ locatorId: 123 })).valid).toBe(false);
  });
});

// ── OE-3xx: UUID v7 (OQ-1) ────────────────────────────────────────────────────

describe('OE-3xx eventId must be UUID v7', () => {
  it('OE-301: a UUID v4 is rejected (version nibble must be 7)', () => {
    const r = validateOperationalEnvelope(validEnvelope({ eventId: '018f1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b' }));
    expect(r.valid).toBe(false);
    expect(r.errors.join()).toMatch(/UUID v7/);
  });

  it('OE-302: a non-uuid string is rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ eventId: 'not-a-uuid' })).valid).toBe(false);
  });

  it('OE-303: wrong variant bits rejected', () => {
    // variant nibble must be 8/9/a/b
    expect(validateOperationalEnvelope(validEnvelope({ eventId: '018f1a2b-3c4d-7e5f-0a9b-0c1d2e3f4a5b' })).valid).toBe(false);
  });
});

// ── OE-4xx: correlation scope fields + operationId nullability ────────────────

describe('OE-4xx operationId / stepId / pageKey are string|null', () => {
  it('OE-401: operationId null accepted (record-time)', () => {
    expect(validateOperationalEnvelope(validEnvelope({ operationId: null })).valid).toBe(true);
  });

  it('OE-402: operationId as a number rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ operationId: 42 })).valid).toBe(false);
  });

  it('OE-403: stepId / pageKey null accepted', () => {
    expect(validateOperationalEnvelope(validEnvelope({ stepId: null, pageKey: null })).valid).toBe(true);
  });
});

// ── OE-5xx: canonical timestamps ──────────────────────────────────────────────

describe('OE-5xx canonical timestamps', () => {
  it('OE-501: missing occurredAt rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ occurredAt: undefined })).valid).toBe(false);
  });

  it('OE-502: non-positive timestamps rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ occurredAt: 0 })).valid).toBe(false);
    expect(validateOperationalEnvelope(validEnvelope({ persistedAt: -1 })).valid).toBe(false);
  });

  it('OE-503: persistedAt before occurredAt rejected', () => {
    const r = validateOperationalEnvelope(validEnvelope({ occurredAt: 1000, persistedAt: 999 }));
    expect(r.valid).toBe(false);
    expect(r.errors.join()).toMatch(/persistedAt.*occurredAt/);
  });

  it('OE-504: persistedAt === occurredAt accepted', () => {
    expect(validateOperationalEnvelope(validEnvelope({ occurredAt: 1000, persistedAt: 1000 })).valid).toBe(true);
  });
});

// ── OE-6xx: envelope/producer/version + payload ───────────────────────────────

describe('OE-6xx envelope/producer/version + payload', () => {
  it('OE-601: wrong envelopeVersion rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ envelopeVersion: 2 })).valid).toBe(false);
  });

  it('OE-602: unknown producer rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ producer: 'analytics' })).valid).toBe(false);
  });

  it('OE-603: non-number producerVersion rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ producerVersion: '1' })).valid).toBe(false);
  });

  it('OE-604: missing payload rejected', () => {
    expect(validateOperationalEnvelope(validEnvelope({ payload: undefined })).valid).toBe(false);
  });

  it('OE-605: non-object envelope rejected without throwing', () => {
    expect(validateOperationalEnvelope(null).valid).toBe(false);
    expect(validateOperationalEnvelope('x').valid).toBe(false);
    expect(validateOperationalEnvelope(undefined).valid).toBe(false);
  });

  it('OE-606: accumulates ALL errors (not fail-fast)', () => {
    const r = validateOperationalEnvelope({ envelopeVersion: 9, producer: 'x' });
    expect(r.errors.length).toBeGreaterThan(3);
  });
});

// ── OE-7xx: dataset validation (PR-4 "0 schema violations") ───────────────────

describe('OE-7xx dataset acceptance', () => {
  it('OE-701: all-valid dataset is accepted', () => {
    const ds = validateOperationalDataset([validEnvelope(), validEnvelope({ producer: 'resolver' })]);
    expect(ds).toMatchObject({ accepted: true, total: 2, invalidCount: 0 });
  });

  it('OE-702: any invalid record fails acceptance and is reported by index', () => {
    const ds = validateOperationalDataset([validEnvelope(), validEnvelope({ locatorId: '' })]);
    expect(ds.accepted).toBe(false);
    expect(ds.invalidCount).toBe(1);
    expect(ds.invalid[0].index).toBe(1);
    expect(ds.invalid[0].errors.join()).toMatch(/locatorId/);
  });

  it('OE-703: empty dataset is trivially accepted', () => {
    expect(validateOperationalDataset([])).toMatchObject({ accepted: true, total: 0, invalidCount: 0 });
  });
});
