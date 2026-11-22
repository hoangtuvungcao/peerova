import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { VECTOR } from './helpers.mjs';

test('PKCS8-prefix import matches RFC 8032 test vector 1', async () => {
  const seed = C.fromHex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  const k = await C.loadSigningKey(C.b64urlEncode(seed));
  assert.equal(C.toHex(k.publicRaw), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, k.privateKey, new Uint8Array(0)));
  assert.equal(C.toHex(sig), 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
});

test('tools/test-vector.json verifies (public key, payload, signature)', async () => {
  const k = await C.loadSigningKey(VECTOR.seed_b64url);
  assert.equal(C.b64urlEncode(k.publicRaw), VECTOR.public_key_b64url);
  const pub = await crypto.subtle.importKey('raw', C.b64urlDecode(VECTOR.public_key_b64url), { name: 'Ed25519' }, false, ['verify']);
  const [h, p, s] = VECTOR.lease.split('.');
  assert.equal(h, 'pvl1');
  assert.equal(`${h}.${p}`, VECTOR.signing_input);
  assert.equal(new TextDecoder().decode(C.b64urlDecode(p)), VECTOR.payload_json);
  assert.ok(await crypto.subtle.verify({ name: 'Ed25519' }, pub, C.b64urlDecode(s), new TextEncoder().encode(VECTOR.signing_input)));
  // Deterministic: re-signing gives the identical token.
  assert.equal(await C.signLease(k, VECTOR.payload), VECTOR.lease);
  // Tampering breaks it.
  const bad = VECTOR.lease.slice(0, -2) + (VECTOR.lease.endsWith('A') ? 'BA' : 'AA');
  assert.equal(await C.verifyLease(pub, bad), null);
  assert.deepEqual(await C.verifyLease(pub, VECTOR.lease), VECTOR.payload);
  assert.ok(!/[=+/]/.test(VECTOR.lease), 'base64url without padding');
});

test('license keys follow CONTRACT format and normalise', () => {
  const re = /^PVA-[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;
  for (let i = 0; i < 200; i++) assert.match(C.generateLicenseKey(), re);
  const k = C.generateLicenseKey();
  assert.equal(C.normalizeLicenseKey('  ' + k.toLowerCase() + ' '), k);
  assert.equal(C.normalizeLicenseKey('PVA-OOOOO-IIIII-LLLLL-00000'), 'PVA-00000-11111-11111-00000');
  assert.equal(C.normalizeLicenseKey('PVA-ABC'), null);
  assert.equal(C.normalizeLicenseKey('P2PT-AAAAA-BBBBB-CCCCC-DDDDD'), null, 'old prefix rejected');
  assert.equal(C.normalizeLicenseKey('PVA-UUUUU-00000-00000-00000'), null);
});

test('password hashing uses PBKDF2 100k and verifies', async () => {
  const h = await C.hashPassword('hunter2hunter2');
  assert.match(h, /^pbkdf2-sha256\$100000\$/);
  assert.ok(await C.verifyPassword('hunter2hunter2', h));
  assert.ok(!(await C.verifyPassword('hunter2hunter3', h)));
});
