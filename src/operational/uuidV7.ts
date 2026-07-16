/**
 * uuidV7.ts — Operational Platform (Bucket A, WP-O2.5)
 *
 * UUID v7 generator (RFC 9562) for the envelope's `eventId`.
 *
 * WHY THIS EXISTS (it is not a reinvention):
 * PR-3/OQ-1 froze UUID v7 as occurrence identity — time-ordered, so a stream of
 * events sorts chronologically by id alone. But nothing in this repo can produce
 * one:
 *   - `uuid@9.0.1` (the installed dep) has no `v7` export; v7 landed in uuid@10.
 *   - `crypto.randomUUID()` — used by every api-* module — is v4, which the
 *     WP-O1 validator's UUID_V7_RE rejects by design.
 * Upgrading a dependency shared by every api-* module to serve one new bounded
 * context is a wider blast radius than this WP warrants, so the generator lives
 * here, scoped to the Operational Platform, and is pinned by UV-1xx tests to the
 * exact regex the validator enforces.
 *
 * Layout (RFC 9562 §5.7):
 *   bytes 0-5   48-bit big-endian Unix epoch ms   (time-ordering)
 *   byte  6     version nibble 0b0111 + 4 random bits
 *   byte  8     variant bits 0b10 + 6 random bits
 *   remainder   random
 */
import { randomBytes } from 'crypto';

/**
 * Generate a UUID v7.
 * @param now epoch ms to encode. Injectable for deterministic tests; defaults to
 *            the current clock. Callers should not normally pass this.
 */
export function uuidV7(now: number = Date.now()): string {
  const b = randomBytes(16);

  // Bytes 0-5: 48-bit big-endian timestamp. This prefix is what makes v7 ids
  // sort chronologically as plain strings.
  b.writeUIntBE(now, 0, 6);

  b[6] = (b[6] & 0x0f) | 0x70; // version 7, low nibble stays random
  b[8] = (b[8] & 0x3f) | 0x80; // variant 10xx, low 6 bits stay random

  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
