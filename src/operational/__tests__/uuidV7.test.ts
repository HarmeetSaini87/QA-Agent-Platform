/**
 * uuidV7.test.ts — Operational Platform (WP-O2.5)
 *
 * `eventId` identity. PR-3/OQ-1 froze UUID v7 for occurrence identity, but the
 * repo's uuid@9 has no v7 export and crypto.randomUUID() is v4 — which our own
 * WP-O1 validator rejects. This is the generator that closes that gap.
 *
 *   UV-1xx  RFC 9562 shape (version nibble, variant bits, UUID_V7_RE)
 *   UV-2xx  time-ordering (the whole point of v7 over v4)
 *   UV-3xx  uniqueness
 *   UV-4xx  contract closure — the validator accepts what we generate
 */
import { describe, it, expect } from 'vitest';
import { uuidV7 } from '../uuidV7';
import { UUID_V7_RE } from '../types/operationalEnvelope';
import { validateOperationalEnvelope } from '../operationalEnvelopeValidator';

// ── UV-1xx: RFC 9562 shape ────────────────────────────────────────────────────

describe('UV-1xx RFC 9562 shape', () => {
  it('UV-101: matches the UUID_V7_RE the validator enforces', () => {
    for (let i = 0; i < 200; i++) expect(uuidV7()).toMatch(UUID_V7_RE);
  });

  it('UV-102: version nibble is 7', () => {
    // 8-4-4-4-12 → third group's first char is the version.
    for (let i = 0; i < 50; i++) expect(uuidV7().split('-')[2][0]).toBe('7');
  });

  it('UV-103: variant bits are 10xx (fourth group starts 8|9|a|b)', () => {
    for (let i = 0; i < 200; i++) expect('89ab').toContain(uuidV7().split('-')[3][0]);
  });

  it('UV-104: is 36 chars in canonical 8-4-4-4-12 form', () => {
    const id = uuidV7();
    expect(id).toHaveLength(36);
    expect(id.split('-').map(s => s.length)).toEqual([8, 4, 4, 4, 12]);
  });
});

// ── UV-2xx: time-ordering (why v7, not v4) ────────────────────────────────────

describe('UV-2xx time-ordering', () => {
  it('UV-201: encodes the 48-bit big-endian ms timestamp in the leading bits', () => {
    const ts = Date.UTC(2026, 6, 16, 10, 0, 0);
    const id = uuidV7(ts);
    const hex = id.slice(0, 8) + id.slice(9, 13); // first 6 bytes = 48-bit ts
    expect(parseInt(hex, 16)).toBe(ts);
  });

  it('UV-202: later timestamps sort lexicographically after earlier ones', () => {
    const early = uuidV7(Date.UTC(2026, 0, 1));
    const mid   = uuidV7(Date.UTC(2026, 6, 16));
    const late  = uuidV7(Date.UTC(2026, 11, 31));
    expect([late, early, mid].sort()).toEqual([early, mid, late]);
  });

  it('UV-203: lexicographic sort of ids equals chronological sort of their timestamps', () => {
    const stamps = [5_000_000, 1_000_000, 9_000_000, 3_000_000];
    const pairs  = stamps.map(t => ({ t, id: uuidV7(t) }));
    const byId   = [...pairs].sort((a, b) => a.id.localeCompare(b.id)).map(p => p.t);
    expect(byId).toEqual([...stamps].sort((a, b) => a - b));
  });

  it('UV-204: defaults to the current clock', () => {
    const before = Date.now();
    const id     = uuidV7();
    const after  = Date.now();
    const ts     = parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });
});

// ── UV-3xx: uniqueness ────────────────────────────────────────────────────────

describe('UV-3xx uniqueness', () => {
  it('UV-301: 10k ids in a tight loop are all distinct', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10_000; i++) ids.add(uuidV7());
    expect(ids.size).toBe(10_000);
  });

  it('UV-302: ids sharing one timestamp still differ (random tail)', () => {
    const ts  = Date.UTC(2026, 6, 16);
    const ids = new Set(Array.from({ length: 1000 }, () => uuidV7(ts)));
    expect(ids.size).toBe(1000);
  });
});

// ── UV-4xx: contract closure ──────────────────────────────────────────────────

describe('UV-4xx contract closure with the WP-O1 validator', () => {
  it('UV-401: an envelope carrying a generated id passes validation', () => {
    const res = validateOperationalEnvelope({
      envelopeVersion: 1,
      eventId:         uuidV7(),
      producer:        'healing',
      producerVersion: 1,
      locatorId:       'loc-1',
      operationId:     'run-1',
      stepId:          '3',
      pageKey:         null,
      occurredAt:      1_700_000_000_000,
      persistedAt:     1_700_000_000_001,
      payload:         {},
    });
    expect(res).toEqual({ valid: true, errors: [] });
  });

  it('UV-402: crypto.randomUUID() (v4) would NOT pass — this generator is required', async () => {
    const { randomUUID } = await import('crypto');
    expect(randomUUID()).not.toMatch(UUID_V7_RE);
  });
});
