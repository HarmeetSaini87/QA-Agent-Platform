import { describe, it, expect } from 'vitest';
import { encryptCredential, decryptCredential } from '../mobile-crypto';

describe('mobile-crypto', () => {
  it('round-trips a credential', () => {
    const original = 'super-secret-api-key-12345';
    const enc = encryptCredential(original);
    expect(enc).not.toBe(original);
    expect(decryptCredential(enc)).toBe(original);
  });

  it('produces different ciphertext each call (IV randomised)', () => {
    const enc1 = encryptCredential('same-value');
    const enc2 = encryptCredential('same-value');
    expect(enc1).not.toBe(enc2);
  });

  it('throws on tampered ciphertext', () => {
    const enc = encryptCredential('test');
    const tampered = enc.slice(0, -4) + 'XXXX';
    expect(() => decryptCredential(tampered)).toThrow();
  });
});
