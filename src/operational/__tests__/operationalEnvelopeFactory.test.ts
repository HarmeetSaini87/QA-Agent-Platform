/**
 * operationalEnvelopeFactory.test.ts — Operational Platform (WP-O2.5)
 *
 * The one canonical way to construct an OperationalEnvelope. Producers supply
 * only what they know (correlation + payload); the factory stamps the envelope
 * mechanics (envelopeVersion, eventId, persistedAt) so WP-O3/O4/O5 cannot drift
 * on envelope construction — "one canonical producer per concept."
 *
 *   EF-1xx  stamped fields (envelopeVersion / eventId / persistedAt)
 *   EF-2xx  producer-supplied fields pass through untouched
 *   EF-3xx  the persistedAt >= occurredAt invariant holds under clock skew
 *   EF-4xx  contract closure — output always validates, per producer
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { makeOperationalEnvelope } from '../operationalEnvelopeFactory';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';
import {
  OPERATIONAL_ENVELOPE_VERSION,
  UUID_V7_RE,
  type OperationalProducer,
} from '../types/operationalEnvelope';

const OCCURRED_AT = Date.UTC(2026, 6, 16, 10, 0, 0);

function input(over: Record<string, unknown> = {}) {
  return {
    producer:        'healing' as OperationalProducer,
    producerVersion: 1,
    locatorId:       'loc-123',
    operationId:     'run-abc',
    stepId:          '3',
    pageKey:         'https://app.test/page',
    occurredAt:      OCCURRED_AT,
    payload:         { tier: 'T2' },
    ...over,
  };
}

afterEach(() => vi.useRealTimers());

// ── EF-1xx: stamped fields ────────────────────────────────────────────────────

describe('EF-1xx factory-stamped fields', () => {
  it('EF-101: stamps the frozen envelopeVersion', () => {
    expect(makeOperationalEnvelope(input()).envelopeVersion).toBe(OPERATIONAL_ENVELOPE_VERSION);
  });

  it('EF-102: stamps a UUID v7 eventId', () => {
    expect(makeOperationalEnvelope(input()).eventId).toMatch(UUID_V7_RE);
  });

  it('EF-103: eventId is a fresh occurrence identity on every call', () => {
    const ids = new Set(Array.from({ length: 500 }, () => makeOperationalEnvelope(input()).eventId));
    expect(ids.size).toBe(500);
  });

  it('EF-104: stamps persistedAt from the current clock', () => {
    vi.useFakeTimers().setSystemTime(OCCURRED_AT + 5_000);
    expect(makeOperationalEnvelope(input()).persistedAt).toBe(OCCURRED_AT + 5_000);
  });
});

// ── EF-2xx: pass-through ──────────────────────────────────────────────────────

describe('EF-2xx producer-supplied fields pass through', () => {
  it('EF-201: carries correlation + payload verbatim', () => {
    const e = makeOperationalEnvelope(input());
    expect(e).toMatchObject({
      producer:        'healing',
      producerVersion: 1,
      locatorId:       'loc-123',
      operationId:     'run-abc',
      stepId:          '3',
      pageKey:         'https://app.test/page',
      occurredAt:      OCCURRED_AT,
      payload:         { tier: 'T2' },
    });
  });

  it('EF-202: preserves nulls — does not coerce them to undefined or ""', () => {
    const e = makeOperationalEnvelope(input({ operationId: null, stepId: null, pageKey: null }));
    expect([e.operationId, e.stepId, e.pageKey]).toEqual([null, null, null]);
  });

  it('EF-203: does not mutate the caller payload object', () => {
    const payload = { tier: 'T2' };
    makeOperationalEnvelope(input({ payload }));
    expect(payload).toEqual({ tier: 'T2' });
  });

  it('EF-204: holds the payload by reference — no deep clone of producer data', () => {
    const payload = { tier: 'T2' };
    expect(makeOperationalEnvelope(input({ payload })).payload).toBe(payload);
  });
});

// ── EF-3xx: clock-skew invariant ──────────────────────────────────────────────

describe('EF-3xx persistedAt >= occurredAt under clock skew', () => {
  it('EF-301: normal case — persistedAt is at or after occurredAt', () => {
    vi.useFakeTimers().setSystemTime(OCCURRED_AT + 50);
    const e = makeOperationalEnvelope(input());
    expect(e.persistedAt).toBeGreaterThanOrEqual(e.occurredAt);
  });

  it('EF-302: a FUTURE occurredAt (skewed spec-process clock) still yields a valid envelope', () => {
    // The heal event is stamped by the spec process; persistedAt by the server.
    // A server clock trailing the spec clock must not silently produce records
    // the sink then drops for persistedAt < occurredAt.
    vi.useFakeTimers().setSystemTime(OCCURRED_AT - 30_000); // server 30s behind
    const e = makeOperationalEnvelope(input({ occurredAt: OCCURRED_AT }));
    expect(e.persistedAt).toBe(OCCURRED_AT); // clamped up to the occurrence
    expect(validateOperationalEnvelope(e).valid).toBe(true);
  });

  it('EF-303: clamping never drags persistedAt backwards when the clock is ahead', () => {
    vi.useFakeTimers().setSystemTime(OCCURRED_AT + 10_000);
    expect(makeOperationalEnvelope(input()).persistedAt).toBe(OCCURRED_AT + 10_000);
  });
});

// ── EF-4xx: contract closure ──────────────────────────────────────────────────

describe('EF-4xx contract closure', () => {
  it.each<OperationalProducer>(['healing', 'resolver', 'widget'])(
    'EF-401: a %s envelope from the factory always passes the WP-O1 validator',
    (producer) => {
      const e = makeOperationalEnvelope(input({ producer }));
      expect(validateOperationalEnvelope(e)).toEqual({ valid: true, errors: [] });
    },
  );

  it('EF-402: record-time shape (widget — no run/step scope) validates', () => {
    const e = makeOperationalEnvelope(input({
      producer: 'widget', operationId: null, stepId: null,
    }));
    expect(validateOperationalEnvelope(e)).toEqual({ valid: true, errors: [] });
  });

  it('EF-403: the factory does not smuggle past the Correlation Law — a blank locatorId still fails validation', () => {
    // The factory is a constructor, not a second gate: garbage in stays invalid,
    // and the sink is what refuses to write it.
    const e = makeOperationalEnvelope(input({ locatorId: '' }));
    expect(validateOperationalEnvelope(e).valid).toBe(false);
  });
});
