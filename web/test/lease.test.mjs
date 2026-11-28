import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { makeApp, mid, VECTOR } from './helpers.mjs';
import { FREE_EXPIRES_AT } from '../src/plans.js';

const lease = (app, key, m, extra = {}) => app.call('POST', '/api/v1/lease', { body: { key, mid: m, hostname: 'srv-1', version: '0.2.0', ...extra } });

test('verified signup -> permanent Dev key -> signed lease verifies with /api/v1/pubkey', async () => {
  const app = await makeApp();
  const { key, licenseId, data } = await app.signup('dev@studio.vn');
  assert.match(key, /^PVA-[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/);
  assert.equal(data.trial, null);
  assert.equal(data.license.plan, 'dev');
  assert.equal(data.license.expires_at, FREE_EXPIRES_AT, 'starter access does not expire after a trial');

  // Only the hash is stored.
  const row = await app.DB.prepare('SELECT key_hash FROM licenses WHERE id = ?').bind(licenseId).first();
  assert.equal(row.key_hash, await C.sha256Hex(key));
  const dump = JSON.stringify((await app.DB.prepare('SELECT * FROM licenses').all()).results);
  assert.ok(!dump.includes(key));

  const pk = await app.call('GET', '/api/v1/pubkey');
  assert.equal(pk.status, 200);
  assert.deepEqual(pk.data, { alg: 'Ed25519', key: VECTOR.public_key_b64url });

  const m = mid(1);
  const r = await lease(app, key, m);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(r.data.exp - (now + 7 * 86400)) <= 2);
  assert.ok(Math.abs(r.data.renew_after - (now + 6 * 3600)) <= 2);

  const [h, p, s] = r.data.lease.split('.');
  assert.equal(h, 'pvl1');
  const pub = await crypto.subtle.importKey('raw', C.b64urlDecode(pk.data.key), { name: 'Ed25519' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'Ed25519' }, pub, C.b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`)));
  const payloadJson = new TextDecoder().decode(C.b64urlDecode(p));
  const payload = JSON.parse(payloadJson);
  assert.deepEqual(Object.keys(payload), ['v', 'lid', 'pid', 'plan', 'srv', 'ccu', 'mid', 'iat', 'exp']);
  assert.equal(payload.v, 1);
  assert.equal(payload.lid, licenseId);
  assert.equal(payload.pid, data.project.id);
  assert.equal(payload.plan, 'dev');
  assert.equal(payload.srv, 1);
  assert.equal(payload.ccu, 3);
  assert.equal(payload.mid, m);
  assert.equal(payload.exp, r.data.exp);
  assert.ok(!payloadJson.includes(' '), 'compact JSON');

  // Renewal on the same machine works; lease + activation logged.
  assert.equal((await lease(app, key, m)).status, 200);
  const acts = (await app.DB.prepare('SELECT * FROM activations WHERE license_id = ?').bind(licenseId).all()).results;
  assert.equal(acts.length, 1);
  assert.equal(acts[0].hostname, 'srv-1');
  const leases = (await app.DB.prepare('SELECT * FROM leases WHERE license_id = ?').bind(licenseId).all()).results;
  assert.equal(leases.length, 2);
});

test('lease rejections: invalid_key, expired, revoked, server_limit', async () => {
  const app = await makeApp();
  const { key, licenseId, u } = await app.signup('rej@studio.vn');

  let r = await lease(app, 'PVA-AAAAA-BBBBB-CCCCC-DDDDD', mid(1));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'invalid_key');
  r = await lease(app, key.replace(/^PVA-/, 'P2PT-'), mid(1));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'invalid_key', 'old P2PT- prefix no longer accepted');
  r = await lease(app, 'garbage', mid(1));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'invalid_key');
  r = await lease(app, key, 'not-hex!');
  assert.equal(r.status, 400);

  // Dev srv=1 -> second machine refused, first still fine.
  assert.equal((await lease(app, key, mid(1))).status, 200);
  r = await lease(app, key, mid(2));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'server_limit');
  assert.equal((await lease(app, key, mid(1))).status, 200);

  // Activation older than 8 days no longer counts.
  await app.DB.prepare('UPDATE activations SET last_seen = ? WHERE license_id = ?').bind(Math.floor(Date.now() / 1000) - 9 * 86400, licenseId).run();
  assert.equal((await lease(app, key, mid(2))).status, 200);
  r = await lease(app, key, mid(1));
  assert.equal(r.data.error, 'server_limit');

  // Owner revokes activation of mid(2): that machine is refused, slot frees for mid(1).
  const list = await u('GET', `/api/v1/licenses/${licenseId}/activations`);
  const a2 = list.data.activations.find((a) => a.mid === mid(2));
  assert.equal((await u('POST', `/api/v1/activations/${a2.id}/revoke`, { body: {} })).status, 200);
  r = await lease(app, key, mid(2));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'revoked');
  assert.equal((await lease(app, key, mid(1))).status, 200);

  // Expired license.
  await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(Math.floor(Date.now() / 1000) - 1, licenseId).run();
  r = await lease(app, key, mid(1));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'expired');

  // Revoked license (checked before expiry).
  await app.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(licenseId).run();
  r = await lease(app, key, mid(1));
  assert.equal(r.status, 403); assert.equal(r.data.error, 'revoked');
});

test('server_limit with srv+1 machines on a paid plan (indie srv=3)', async () => {
  const app = await makeApp();
  const { key, licenseId } = await app.signup('indie@studio.vn');
  await app.DB.prepare("UPDATE licenses SET plan = 'indie', srv = 3, ccu = 200 WHERE id = ?").bind(licenseId).run();
  for (let i = 1; i <= 3; i++) assert.equal((await lease(app, key, mid(i))).status, 200);
  const r = await lease(app, key, mid(4));
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'server_limit');
});

test('regenerate key invalidates the old one', async () => {
  const app = await makeApp();
  const { key, licenseId, u } = await app.signup('regen@studio.vn');
  const r = await u('POST', `/api/v1/licenses/${licenseId}/regenerate`, { body: {} });
  assert.equal(r.status, 200);
  assert.notEqual(r.data.key, key);
  assert.equal((await lease(app, key, mid(1))).data.error, 'invalid_key');
  assert.equal((await lease(app, r.data.key, mid(1))).status, 200);
});

test('lease endpoint is rate limited per key', async () => {
  const app = await makeApp({ RL_LEASE_KEY: '5' });
  const { key } = await app.signup('rl@studio.vn');
  for (let i = 0; i < 5; i++) assert.equal((await lease(app, key, mid(1))).status, 200);
  const r = await lease(app, key, mid(1));
  assert.equal(r.status, 429);
  assert.equal(r.data.error, 'rate_limited');
});

test('telemetry (lease-authenticated) feeds public stats and dashboard usage', async () => {
  const app = await makeApp();
  let s = await app.call('GET', '/api/v1/stats/public');
  assert.equal(s.status, 200);
  assert.deepEqual(s.data, {}, 'no data below the sample threshold');

  const { key, u } = await app.signup('tele@studio.vn');
  const l = (await lease(app, key, mid(7))).data.lease;
  let r = await app.call('POST', '/api/v1/telemetry', { body: { lease: l, ccu: 12, connects: { ipv6: 3, mapped: 1, punched: 5, lan: 0 }, failures: 1 } });
  assert.equal(r.status, 204);
  r = await app.call('POST', '/api/v1/telemetry', { body: { lease: l, ccu: 20, connects: { ipv6: 1, mapped: 0, punched: 0, lan: 0 }, failures: 0 } });
  assert.equal(r.status, 204);
  r = await app.call('POST', '/api/v1/telemetry', { body: { lease: l.slice(0, -3) + 'AAA', ccu: 1 } });
  assert.equal(r.status, 401);
  r = await app.call('POST', '/api/v1/telemetry', { body: { lease: VECTOR.lease.replace('pvl1', 'pvl2'), ccu: 1 } });
  assert.equal(r.status, 401);

  s = await app.call('GET', '/api/v1/stats/public');
  assert.deepEqual(s.data, {}, 'still below STATS_MIN_SAMPLE (11 < 1000)');

  const usage = await u('GET', '/api/v1/usage?days=7');
  assert.equal(usage.status, 200);
  assert.equal(usage.data.series.length, 7);
  const today = usage.data.series[6];
  assert.equal(today.ipv6, 4);
  assert.equal(today.punched, 5);
  assert.equal(today.ccu_peak, 20);
});
