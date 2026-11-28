// Fixes from the independent security review: rendezvous impersonation, email verification,
// Node deployment links / client IP, lobby ownership.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { createApp, proxiedIp } from '../server/node-server.mjs';
import { connectSmtpNode } from '../server/smtp-node.mjs';
import { startFakeSmtp, parts } from './fake-smtp.mjs';
import { makeApp, VECTOR } from './helpers.mjs';

const SID = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 7 + i));
const now = () => Math.floor(Date.now() / 1000);

// ------------------------------------------------------------------ 1. rendezvous impersonation
test('rdv: a sid owned by a licensed lease (spk == sid) refuses other pollers for 24 h and keeps its clients', async () => {
  const app = await makeApp({ RL_RDV_CONNECT: '1000', RL_RDV_POLL: '1000' });
  const s = await app.signup('owner@peerova.test');
  const lease = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789', spk: SID } })).data.lease;
  const poll = (body = {}, auth) => app.call('POST', '/api/v1/rdv/poll', { body: { sid: SID, port: 47000, ...body }, headers: auth ? { authorization: auth } : {}, ip: '198.51.100.10' });
  const own = await poll({}, `Lease ${lease}`);
  assert.equal(own.status, 200); assert.equal(own.data.mode, 'licensed'); assert.equal(own.data.tok, undefined);
  await app.call('POST', '/api/v1/rdv/connect', { body: { sid: SID, session: 'c1', port: 50000 }, ip: '203.0.113.9' });
  // attacker knows the sid (it is in the ticket): no lease, a lease of another license, or a forged token
  const other = await app.signup('attacker@peerova.test');
  const otherLease = (await app.call('POST', '/api/v1/lease', { body: { key: other.key, mid: 'fedcba9876543210' } })).data.lease;
  for (const auth of [undefined, `Lease ${otherLease}`, 'Lease garbage-token-xx']) {
    const r = await poll({ tok: 'x'.repeat(32) }, auth);
    assert.equal(r.status, 401, String(auth)); assert.deepEqual(r.data, { error: 'unauthorized' });
  }
  // the queued client is still there for the real server; nothing leaked
  const back = await poll({}, `Lease ${lease}`);
  assert.deepEqual(back.data.clients.map((x) => [x.session, x.ip]), [['c1', '203.0.113.9']]);
  // after 24 h without an owner poll the sid is free again (dev mode)
  await app.DB.prepare('UPDATE rdv_bind SET owner_ts = ? WHERE sid = ?').bind(now() - 24 * 3600 - 5, SID).run();
  const late = await poll();
  assert.equal(late.status, 200); assert.equal(late.data.mode, 'dev');
});

test('rdv: dev pollers are bound by a poll token while it is fresh (2 min); first poll after expiry works without it', async () => {
  const app = await makeApp({ RL_RDV_POLL: '1000' });
  const poll = (body = {}, ip = '198.51.100.20') => app.call('POST', '/api/v1/rdv/poll', { body: { sid: SID, port: 47000, ...body }, ip });
  const first = await poll();
  assert.equal(first.status, 200); assert.equal(first.data.mode, 'dev');
  const tok = first.data.tok;
  assert.match(tok, /^[A-Za-z0-9_-]{24,}$/);
  // the token is stored hashed only
  const row = await app.DB.prepare('SELECT tok_hash FROM rdv_bind WHERE sid = ?').bind(SID).first();
  assert.equal(row.tok_hash, await C.sha256Hex(tok));
  // same server echoes it
  const again = await poll({ tok });
  assert.equal(again.status, 200); assert.equal(again.data.tok, tok);
  // someone else (no / wrong token) is refused while the token is fresh
  assert.equal((await poll({}, '203.0.113.66')).status, 401);
  assert.equal((await poll({ tok: tok.slice(0, -2) + 'zz' }, '203.0.113.66')).status, 401);
  // backward compatibility: once the token is stale (> 2 min since the last poll) a poll without it gets a new token
  await app.DB.prepare('UPDATE rdv_bind SET tok_ts = ? WHERE sid = ?').bind(now() - 121, SID).run();
  const fresh = await poll();
  assert.equal(fresh.status, 200); assert.notEqual(fresh.data.tok, tok);
  assert.equal((await poll({ tok })).status, 401, 'the old token no longer works');
  // the owner can always take the sid over
  const s = await app.signup('takeover@peerova.test');
  const lease = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789', spk: SID } })).data.lease;
  const o = await app.call('POST', '/api/v1/rdv/poll', { body: { sid: SID, port: 47000 }, headers: { authorization: `Lease ${lease}` } });
  assert.equal(o.status, 200); assert.equal(o.data.mode, 'licensed');
  assert.equal((await poll({ tok: fresh.data.tok })).status, 401, 'dev pollers are now refused');
});

// ------------------------------------------------------------------ 2. email verification
test('signup sends a verification link; no license or admin rights until verified', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env, ADMIN_EMAILS: 'boss@peerova.test', RL_VERIFY_RESEND: '2' });
  try {
    const u = app.client();
    const r = await u('POST', '/api/v1/auth/signup', { body: { email: 'boss@peerova.test', password: 'bosspassword1' } });
    assert.equal(r.status, 201);
    assert.equal(r.data.trial, null); assert.equal(r.data.verify_required, true); assert.equal(r.data.user.is_admin, false);
    assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM licenses').first()).n, 0, 'no license before verification');
    let me = (await u('GET', '/api/v1/me')).data.user;
    assert.equal(me.email_verified, false); assert.equal(me.is_admin, false);
    await app.enable2fa(u);
    assert.equal((await u('GET', '/api/v1/admin/overview')).status, 404, 'ADMIN_EMAILS + 2FA is not enough without a verified email');
    const project = r.data.project.id;
    assert.equal((await u('POST', '/api/v1/projects', { body: { name: 'p2' } })).status, 403, 'unverified project creation cannot bypass starter verification');
    const ord = await u('POST', '/api/v1/orders', { body: { license_id: 'unverified-license', plan: 'indie', months: 1, currency: 'VND' } });
    assert.equal(ord.status, 403); assert.deepEqual(ord.data, { error: 'email_unverified' });
    // the emailed link (SITE_URL based, token hashed in DB, 24 h)
    await app.flush();
    const mail = smtp.messages.find((m) => m.to.includes('boss@peerova.test'));
    const body = parts(mail.raw)[0].body;
    const m = /https:\/\/peerova\.test\/verify\?token=([A-Za-z0-9_-]+)/.exec(body);
    assert.ok(m, 'verification link in the email');
    const row = await app.DB.prepare('SELECT id, expires_at FROM email_tokens').first();
    assert.equal(row.id, await C.sha256Hex(m[1]));
    assert.ok(Math.abs(row.expires_at - (now() + 86400)) < 5);
    assert.ok(!JSON.stringify(await app.DB.prepare('SELECT * FROM email_tokens').all()).includes(m[1]), 'token stored hashed only');
    // resend: rate limited per user
    assert.equal((await u('POST', '/api/v1/auth/verify/resend', { body: {} })).status, 200);
    assert.equal((await u('POST', '/api/v1/auth/verify/resend', { body: {} })).status, 200);
    assert.equal((await u('POST', '/api/v1/auth/verify/resend', { body: {} })).status, 429);
    // Verify: issue the permanent starter once; token single-use.
    const anon = app.client();
    const v = await anon('POST', '/api/v1/auth/verify', { body: { token: m[1] } });
    assert.equal(v.status, 200); assert.equal(v.data.trial, null); assert.equal(v.data.license.plan, 'dev'); assert.match(v.data.license.key, /^PVA-/);
    assert.equal((await anon('POST', '/api/v1/auth/verify', { body: { token: m[1] } })).status, 400, 'single use');
    me = (await u('GET', '/api/v1/me')).data.user;
    assert.equal(me.email_verified, true); assert.equal(me.is_admin, true);
    assert.equal((await u('GET', '/api/v1/admin/overview')).status, 200);
    assert.equal((await u('POST', '/api/v1/orders', { body: { license_id: v.data.license.license_id, plan: 'indie', months: 1, currency: 'VND' } })).status, 201);
    // A second valid link verifies again without minting another starter.
    await app.flush();
    const links = smtp.messages.map((x) => /verify\?token=([A-Za-z0-9_-]+)/.exec(parts(x.raw)[0].body)).filter(Boolean);
    const v2 = await anon('POST', '/api/v1/auth/verify', { body: { token: links[links.length - 1][1] } });
    assert.equal(v2.status, 200); assert.equal(v2.data.trial, null);
    assert.equal(v2.data.license, null);
    assert.equal((await app.DB.prepare("SELECT COUNT(*) AS n FROM licenses WHERE plan = 'trial'").first()).n, 0);
    assert.ok(project);
  } finally { await smtp.close(); }
});

test('verification: expired / unknown tokens rejected; existing (unverified) users keep sessions and licenses', async () => {
  const app = await makeApp();
  const s = await app.signup('old@peerova.test');
  // simulate an account created before verification existed
  await app.DB.prepare('DELETE FROM email_verified WHERE user_id = ?').bind(s.userId).run();
  const me = await s.u('GET', '/api/v1/me');
  assert.equal(me.status, 200, 'session keeps working'); assert.equal(me.data.user.email_verified, false);
  assert.equal((await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } })).status, 200, 'running servers keep working');
  assert.equal((await s.u('POST', '/api/v1/orders', { body: { license_id: s.licenseId, plan: 'indie', months: 1, currency: 'VND' } })).status, 403);
  const d = await s.u('GET', '/api/v1/dashboard');
  assert.equal(d.data.user.email_verified, false, 'dashboard shows the banner');
  const anon = app.client();
  assert.equal((await anon('POST', '/api/v1/auth/verify', { body: { token: 'nope' } })).status, 400);
  const token = 'expired-token-0123456789';
  await app.DB.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)').bind(await C.sha256Hex(token), s.userId, 'old@peerova.test', now() - 1, now() - 90000).run();
  assert.equal((await anon('POST', '/api/v1/auth/verify', { body: { token } })).status, 400);
  // a token issued for a previous email address does not verify the new one
  const t2 = 'other-email-token-0123456789';
  await app.DB.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)').bind(await C.sha256Hex(t2), s.userId, 'previous@peerova.test', now() + 600, now()).run();
  assert.equal((await anon('POST', '/api/v1/auth/verify', { body: { token: t2 } })).status, 400);
  await app.verifyEmail(s.userId, 'old@peerova.test');
  assert.equal((await s.u('GET', '/api/v1/me')).data.user.email_verified, true);
});

// ------------------------------------------------------------------ 3. Node deployment
test('Node adapter: email links always use SITE_URL, never the Host header', async () => {
  const smtp = await startFakeSmtp();
  const { server, env } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, COOKIE_SECURE: '0', SITE_URL: 'https://site.example', ...smtp.env }, dbFile: ':memory:', connectSmtp: connectSmtpNode });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const H = { 'content-type': 'application/json', 'x-peerova-csrf': '1', host: 'evil.example', 'x-forwarded-host': 'evil.example' };
  try {
    assert.equal(env.SITE_URL, 'https://site.example');
    await fetch(base + '/api/v1/auth/signup', { method: 'POST', headers: H, body: JSON.stringify({ email: 'victim@peerova.test', password: 'victimpass1' }) });
    await fetch(base + '/api/v1/auth/forgot', { method: 'POST', headers: H, body: JSON.stringify({ email: 'victim@peerova.test' }) });
    for (let i = 0; i < 60 && smtp.messages.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(smtp.messages.length, 2);
    const bodies = smtp.messages.map((m) => parts(m.raw).map((p) => p.body).join('\n')).join('\n');
    assert.ok(/https:\/\/site\.example\/verify\?token=/.test(bodies));
    assert.ok(/https:\/\/site\.example\/reset\?token=/.test(bodies));
    assert.ok(!/evil\.example/.test(bodies));
  } finally { server.close(); await smtp.close(); }
  // without SITE_URL the adapter still never uses the Host header
  const plain = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, PORT: '9123' }, dbFile: ':memory:' });
  assert.equal(plain.env.SITE_URL, 'http://localhost:9123');
});

test('Node adapter: X-Forwarded-For uses the right-most (proxy-written) hop', () => {
  assert.equal(proxiedIp({ 'x-forwarded-for': '6.6.6.6, 203.0.113.5' }, '10.0.0.2', 1), '203.0.113.5');
  assert.equal(proxiedIp({ 'x-forwarded-for': '6.6.6.6, 203.0.113.5, 10.0.0.9' }, '10.0.0.2', 2), '203.0.113.5');
  assert.equal(proxiedIp({ 'x-forwarded-for': '203.0.113.5' }, '10.0.0.2', 2), '10.0.0.2', 'fewer hops than proxies: socket address');
  assert.equal(proxiedIp({ 'x-real-ip': '198.51.100.4' }, '10.0.0.2', 1), '198.51.100.4');
  assert.equal(proxiedIp({ 'x-forwarded-for': 'not an ip' }, '10.0.0.2', 1), '10.0.0.2');
  assert.equal(proxiedIp({}, '10.0.0.2', 1), '10.0.0.2');
});

// ------------------------------------------------------------------ 4. lobby ownership
test('lobby: a licensed room needs a lease of the app owner; dev rooms are capped per app and not counted in stats', async () => {
  const app = await makeApp({ RL_LOBBY: '1000' });
  const owner = await app.signup('appowner@peerova.test');
  const stranger = await app.signup('stranger@peerova.test');
  const appId = owner.data.project.id;
  const lease = async (s) => `Lease ${(await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } })).data.lease}`;
  const up = (body, auth) => app.call('POST', '/api/v1/lobby/upsert', { body: { app: appId, ticket: 'pvt_' + 'q'.repeat(40), ...body }, headers: auth ? { authorization: auth } : {} });
  const fake = await up({ public: true, name: 'FREE GEMS click here', max: 50 }, await lease(stranger));
  assert.equal(fake.status, 403); assert.deepEqual(fake.data, { error: 'license_required' });
  const real = await up({ public: true, name: 'Official EU', max: 50, players: 4 }, await lease(owner));
  assert.equal(real.status, 200); assert.equal(real.data.mode, 'licensed');
  const list = (await app.call('GET', `/api/v1/lobby/list?app=${appId}`)).data.lobbies;
  assert.deepEqual(list.map((l) => l.name), ['Official EU']);
  // dev rooms: private, ≤ 3, at most 5 live per app, never in stats
  for (let i = 0; i < 5; i++) assert.equal((await up({ max: 3, players: 3 })).status, 200);
  assert.equal((await up({ max: 3 })).status, 403);
  assert.equal((await up({ max: 3, secret: 'made-up-secret' })).status, 403, 'an unknown secret does not bypass the cap');
  const st = (await app.call('GET', `/api/v1/lobby/stats?app=${appId}`)).data;
  assert.equal(st.lobbies, 1); assert.equal(st.players, 3, 'the licensed starter room still obeys its 3-CCU entitlement');
});
