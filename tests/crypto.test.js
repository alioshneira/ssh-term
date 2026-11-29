const test = require('node:test');
const assert = require('node:assert/strict');

process.env.ENCRYPTION_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const { encrypt, decrypt, isEncrypted } = require('../server/crypto');

test('encrypt y decrypt preservan el texto original con AES-256-GCM', () => {
  const secret = 'S3cr3t!Passw0rd#2026';
  const cipher = encrypt(secret);

  assert.equal(isEncrypted(cipher), true);
  assert.notEqual(cipher, secret);
  assert.equal(decrypt(cipher), secret);
});

test('encrypt genera IV distintos en cada llamada', () => {
  const secret = 'mismo-secreto';
  const c1 = encrypt(secret);
  const c2 = encrypt(secret);

  assert.notEqual(c1, c2);
  assert.equal(decrypt(c1), secret);
  assert.equal(decrypt(c2), secret);
});

test('decrypt falla si el ciphertext fue alterado', () => {
  const cipher = encrypt('integridad');
  const tampered = cipher.slice(0, -2) + 'ff';
  assert.throws(() => decrypt(tampered));
});
