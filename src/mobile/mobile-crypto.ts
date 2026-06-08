import * as crypto from 'crypto';

const ALGO = 'aes-256-gcm';
const KEY_ENV = 'MOBILE_CONFIG_SECRET';

function getKey(): Buffer {
  const secret = process.env[KEY_ENV] ?? 'qa-platform-mobile-default-key-32!!';
  return crypto.createHash('sha256').update(secret).digest();
}

/** Encrypt a plaintext string. Returns `iv:authTag:ciphertext` (hex). */
export function encryptCredential(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
}

/** Decrypt a value produced by encryptCredential. Throws on tampering. */
export function decryptCredential(encoded: string): string {
  const [ivHex, tagHex, ctHex] = encoded.split(':');
  if (!ivHex || !tagHex || !ctHex) throw new Error('Invalid encoded credential format');
  const iv  = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ct  = Buffer.from(ctHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGO, getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
