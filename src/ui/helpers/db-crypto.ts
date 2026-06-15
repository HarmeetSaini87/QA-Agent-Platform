import crypto from 'crypto';

function _dbCryptoKey(): Buffer {
  const secret = process.env.SESSION_SECRET || 'qa-agent-platform-default-secret';
  return crypto.createHash('sha256').update('db-conn-key:' + secret).digest();
}

export function dbEncryptPassword(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _dbCryptoKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join('.');
}

export function dbDecryptPassword(envelope: string): string {
  const [ivB64, tagB64, encB64] = envelope.split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', _dbCryptoKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64')), decipher.final()]).toString('utf8');
}
