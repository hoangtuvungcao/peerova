import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { normalizeSupernodeAddr } from '../src/app.js';
import { makeApp, mid, VECTOR } from './helpers.mjs';

const SPK = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
const decode = (lease) => JSON.parse(new TextDecoder().decode(C.b64urlDecode(lease.split('.')[1])));
const now = () => Math.floor(Date.now() / 1000);

async function paid(app, email) {
  const s = await app.signup(email);
  await app.DB.prepare("UPDATE licenses SET plan = 'indie', srv = 3, ccu = 200 WHERE id = ?").bind(s.licenseId).run();
  return s;
}

test('v2: spk is echoed into the signed lease payload; omitted spk stays v1-compatible', async () => {
  const app = await makeApp();
  const { key } = await app.signup('spk@game.vn');
  let r = await app.call('POST', '/api/v1/lease', { body: { key, mid: mid(1), spk: SPK } });
  assert.equal(r.status, 200);
  const p = decode(r.data.lease);
  assert.equal(p.spk, SPK);
  assert.deepEqual(Object.keys(p), ['v', 'lid', 'pid', 'plan', 'srv', 'ccu', 'mid', 'iat', 'exp', 'spk']);
  const pub = (await C.loadSigningKey(VECTOR.seed_b64url)).publicKey;
  assert.deepEqual(await C.verifyLease(pub, r.data.lease), p);
  r = await app.call('POST', '/api/v1/lease', { body: { key, mid: mid(1) } });
  assert.equal(decode(r.data.lease).spk, undefined);
  for (const bad of ['short', 'A'.repeat(44), 'not base64!']) {
    r = await app.call('POST', '/api/v1/lease', { body: { key, mid: mid(1), spk: bad } });
    assert.equal(r.status, 400, bad); assert.equal(r.data.error, 'bad_spk');
  }
  // test vector v2 verifies too
  assert.deepEqual(await C.verifyLease(pub, VECTOR.v2.lease), VECTOR.v2.payload);
});

test('v2: supernode announce is recorded and listed (paid, valid licenses only, most recent first, max 32)', async () => {
  const app = await makeApp({ RL_LEASE_KEY: '100' });
  const a = await paid(app, 'sn-a@game.vn');
  const b = await paid(app, 'sn-b@game.vn');
  const trial = await app.signup('sn-trial@game.vn');
  let r = await app.call('POST', '/api/v1/lease', { body: { key: a.key, mid: mid(1), supernode: '203.0.113.5:47000' } });
  assert.equal(r.status, 200);
  await app.call('POST', '/api/v1/lease', { body: { key: trial.key, mid: mid(9), supernode: '198.51.100.9:47000' } });
  await app.DB.prepare('UPDATE supernodes SET last_seen = last_seen - 10').run();
  await app.call('POST', '/api/v1/lease', { body: { key: b.key, mid: mid(2), supernode: '[2001:db8::7]:47001' } });
  // CONTRACT §10: listing requires a valid paid lease
  const viewer = await paid(app, 'sn-viewer@game.vn');
  const tok = (await app.call('POST', '/api/v1/lease', { body: { key: viewer.key, mid: mid(77) } })).data.lease;
  const list = () => app.call('GET', '/api/v1/supernodes', { headers: { authorization: `Lease ${tok}` } });

  r = await list();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /private, max-age=60/);
  assert.deepEqual(r.data.supernodes, ['[2001:db8::7]:47001', '203.0.113.5:47000'], 'trial excluded, newest first');

  // bad addresses rejected
  for (const bad of ['192.168.1.5:47000', '127.0.0.1:1', '10.0.0.1:5', '100.64.1.1:3', 'evil.com:80', '1.2.3.4:0', '1.2.3.4:70000', '[::1]:5', '[fe80::1]:5']) {
    r = await app.call('POST', '/api/v1/lease', { body: { key: a.key, mid: mid(1), supernode: bad } });
    assert.equal(r.status, 400, bad); assert.equal(r.data.error, 'bad_supernode');
  }
  assert.equal(normalizeSupernodeAddr('[2001:DB8::7]:47001'), '[2001:db8::7]:47001');

  // revoked / expired / stale licenses drop out
  await app.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(b.licenseId).run();
  r = await list();
  assert.deepEqual(r.data.supernodes, ['203.0.113.5:47000']);
  await app.DB.prepare('UPDATE supernodes SET last_seen = ? WHERE license_id = ?').bind(now() - 31 * 60, a.licenseId).run();
  r = await list();
  assert.deepEqual(r.data.supernodes, []);

  // one row per machine (re-announce updates the address)
  await app.call('POST', '/api/v1/lease', { body: { key: a.key, mid: mid(1), supernode: '203.0.113.6:47000' } });
  const rows = (await app.DB.prepare('SELECT * FROM supernodes WHERE license_id = ?').bind(a.licenseId).all()).results;
  assert.equal(rows.length, 1); assert.equal(rows[0].addr, '203.0.113.6:47000');

  // cap at 32
  const c = await paid(app, 'sn-many@game.vn');
  await app.DB.prepare('UPDATE licenses SET srv = 100 WHERE id = ?').bind(c.licenseId).run();
  for (let i = 1; i <= 40; i++) await app.call('POST', '/api/v1/lease', { body: { key: c.key, mid: mid(100 + i), supernode: `203.0.114.${i}:47000` } });
  r = await list();
  assert.equal(r.data.supernodes.length, 32);
});

test('v2: supernode count only in admin overview, never in public stats', async () => {
  const app = await makeApp({ RL_LEASE_KEY: '100' });
  const a = await paid(app, 'cnt@game.vn');
  await app.call('POST', '/api/v1/lease', { body: { key: a.key, mid: mid(1), supernode: '203.0.113.50:47000' } });
  const s = await app.call('GET', '/api/v1/stats/public');
  assert.ok(!('supernodes' in s.data) && !('servers' in s.data));
  const admin = await app.signup('admin@peerova.test');
  const o = await admin.u('GET', '/api/v1/admin/overview');
  assert.equal(o.data.rdv_nodes, 1);
});
