import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbEncryptPassword, dbDecryptPassword } from '../../src/ui/helpers/db-crypto';

test('round-trips a password', () => {
  const enc = dbEncryptPassword('s3cr3t!');
  assert.notEqual(enc, 's3cr3t!');
  assert.equal(enc.split('.').length, 3); // iv.tag.cipher
  assert.equal(dbDecryptPassword(enc), 's3cr3t!');
});

test('different ciphertext each call (random IV)', () => {
  assert.notEqual(dbEncryptPassword('x'), dbEncryptPassword('x'));
});
