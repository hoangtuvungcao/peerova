// Security batch: CONTRACT §11 dev-mode, password pepper, TOTP 2FA, sessions, alert emails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { totpAt, base32Encode, hotp } from '../src/totp.js';
import { makeApp, mid } from './helpers.mjs';
import { startFakeSmtp, decodeHeader, header } from './fake-smtp.mjs';

const now = () => Math.floor(Date.now() / 1000);
const SID = C.b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => i + 7));
const PEPPER = C.b64urlEncode(new Uint8Array(32).fill(9));

test('TOTP matches RFC 6238 (SHA-1) test vectors', async () => {
  const s = base32Encode(new TextEncoder().encode('12345678901234567890'));
  assert.equal(await totpAt(s, 59), '287082');
  assert.equal(await totpAt(s, 1111111109), '081804');
  assert.equal(await totpAt(s, 1234567890), '005924');
  assert.equal(await hotp(s, 1), '287082');
});

test('§11 rdv: dev mode (no/invalid lease, spk≠sid) delivers ≤3 requests/min; licensed delivers all', async () => {
  const app = await makeApp({ RL_RDV_CONNECT: '1000', RL_LEASE_KEY: '100' });
  const s = await app.signup('rdv@peerova.test');
  let tok;
  const poll = async (auth) => {
    const r = await app.call('POST', '/api/v1/rdv/poll', { body: { sid: SID, port: 47000, ...(tok ? { tok } : {}) }, headers: auth ? { authorization: auth } : {} });
    if (r.data && r.data.tok) tok = r.data.tok;
    return r;
  };
  const queue = async (n, from = 0) => { for (let i = 0; i < n; i++) await app.call('POST', '/api/v1/rdv/connect', { body: { sid: SID, session: (from + i + 1).toString(16), port: 50000 } }); };
  let r = await poll();
  assert.equal(r.data.mode, 'dev');
  await queue(5);
  r = await poll();
  assert.equal(r.data.clients.length, 3, 'dev: 3 per minute');
  await queue(2, 10);
  r = await poll();
  assert.equal(r.data.clients.length, 0, 'quota used; extra requests dropped silently');
  assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM rdv_requests').first()).n, 0);
  // wrong spk (lease bound to another key) => still dev
  const other = C.b64urlEncode(new Uint8Array(32).fill(1));
  const wrong = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: mid(1), spk: other } })).data.lease;
  assert.equal((await poll(`Lease ${wrong}`)).data.mode, 'dev');
  assert.equal((await poll('Lease not-a-token')).data.mode, 'dev');
  // matching spk => licensed, everything delivered
  const good = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: mid(1), spk: SID } })).data.lease;
  await queue(6, 20);
  r = await poll(`Lease ${good}`);
  assert.equal(r.data.mode, 'licensed');
  assert.equal(r.data.clients.length, 6);
  // revoked license => no longer licensed; the sid stays bound to its owner for 24 h, so a non-owner poll is refused
  await app.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(s.licenseId).run();
  const rv = await poll(`Lease ${good}`);
  assert.equal(rv.status, 401); assert.deepEqual(rv.data, { error: 'unauthorized' });
});

test('§11 lobby: dev mode is private-only, max ≤ 3, resolves ≤ 10/hour; licensed caps at lease ccu', async () => {
  const app = await makeApp({ RL_LOBBY: '1000', RL_LOBBY_RESOLVE: '1000' });
  const o = await app.signup('lob@peerova.test');
  const appId = o.data.project.id;
  const up = (body, auth) => app.call('POST', '/api/v1/lobby/upsert', { body: { app: appId, ticket: 'pvt_' + 'z'.repeat(40), ...body }, headers: auth ? { authorization: auth } : {} });
  assert.equal((await up({ public: true, max: 3 })).status, 403);
  assert.equal((await up({ public: false, max: 4 })).status, 403);
  assert.equal((await up({ public: false })).status, 403, 'max must be set (≤ 3) in dev mode');
  const d = await up({ public: false, max: 3, players: 2 });
  assert.equal(d.status, 200); assert.equal(d.data.mode, 'dev');
  for (let i = 0; i < 10; i++) assert.equal((await app.call('GET', `/api/v1/lobby/resolve?code=${d.data.code}`)).status, 200);
  assert.equal((await app.call('GET', `/api/v1/lobby/resolve?code=${d.data.code}`)).status, 404, 'dev code resolves at most 10/hour');
  const lease = (await app.call('POST', '/api/v1/lease', { body: { key: o.key, mid: mid(2) } })).data.lease;
  const l = await up({ public: true, max: 500, players: 120 }, `Lease ${lease}`);
  assert.equal(l.data.mode, 'licensed');
  const row = await app.DB.prepare('SELECT players, max, public FROM lobbies WHERE code = ?').bind(l.data.code).first();
  assert.deepEqual([row.players, row.max, row.public], [3, 3, 1], 'a public licensed room still honors the Dev tier capacity');
});

test('password pepper: new hashes are v2; legacy v1 upgrades transparently on login; v2 needs the pepper', async () => {
  const app = await makeApp({ PASSWORD_PEPPER: PEPPER });
  await app.signup('pep@peerova.test', 'pepperpass1');
  let row = await app.DB.prepare('SELECT pw_hash FROM users WHERE email = ?').bind('pep@peerova.test').first();
  assert.match(row.pw_hash, /^pbkdf2-sha256-v2\$100000\$/);
  // legacy v1 user
  await app.DB.prepare('UPDATE users SET pw_hash = ? WHERE email = ?').bind(await C.hashPassword('legacypass1'), 'pep@peerova.test').run();
  const u = app.client();
  assert.equal((await u('POST', '/api/v1/auth/login', { body: { email: 'pep@peerova.test', password: 'legacypass1' } })).status, 200);
  row = await app.DB.prepare('SELECT pw_hash FROM users WHERE email = ?').bind('pep@peerova.test').first();
  assert.match(row.pw_hash, /^pbkdf2-sha256-v2\$/, 'upgraded to v2');
  assert.equal((await app.client()('POST', '/api/v1/auth/login', { body: { email: 'pep@peerova.test', password: 'legacypass1' } })).status, 200);
  assert.equal((await C.checkPassword('legacypass1', row.pw_hash, null)).ok, false, 'v2 cannot verify without the pepper');
  assert.equal((await C.checkPassword('legacypass1', row.pw_hash, C.decodePepper(PEPPER))).ok, true);
  assert.equal(C.decodePepper('c2hvcnQ'), null, 'pepper < 32 bytes ignored');
});

test('2FA: enrol, login challenge, replay protection, lockout, recovery codes, disable; secret encrypted', async () => {
  const app = await makeApp();
  const s = await app.signup('tfa@peerova.test', 'tfapassword1');
  const { secret, recovery } = await app.enable2fa(s.u);
  assert.equal(recovery.length, 10);
  const stored = await app.DB.prepare('SELECT secret_enc, recovery FROM user_totp').first();
  assert.ok(!stored.secret_enc.includes(secret) && stored.secret_enc.startsWith('v1.'));
  assert.ok(!recovery.some((r) => stored.recovery.includes(r)), 'recovery codes stored hashed');
  assert.equal((await s.u('GET', '/api/v1/me')).data.user.twofa, true);

  const login = async () => {
    const cl = app.client();
    const r = await cl('POST', '/api/v1/auth/login', { body: { email: 'tfa@peerova.test', password: 'tfapassword1' } });
    return { cl, r };
  };
  let { cl, r } = await login();
  assert.equal(r.status, 200); assert.equal(r.data.twofa_required, true);
  assert.equal((await cl('GET', '/api/v1/me')).status, 401, 'no session before the second step');
  // the step used at enrolment cannot be replayed
  const code = await totpAt(secret, now());
  assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code } })).status, 401, 'replay of the enrolment code rejected');
  // next step works once
  const next = await totpAt(secret, now() + 30);
  const ok = await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: next } });
  assert.equal(ok.status, 200);
  assert.equal((await cl('GET', '/api/v1/me')).status, 200);
  ({ cl, r } = await login());
  assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: next } })).status, 401, 'same code reused');
  // recovery code works once
  const rec = await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: recovery[0].toUpperCase() } });
  assert.equal(rec.status, 200);
  ({ cl, r } = await login());
  assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: recovery[0] } })).status, 401);
  // lockout after 5 failures
  await app.DB.prepare('UPDATE user_totp SET failures = 0').run();
  ({ cl, r } = await login());
  for (let i = 0; i < 4; i++) assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: '000000' } })).status, 401);
  assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: '111111' } })).status, 401);
  const locked = await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: recovery[1] } });
  assert.equal(locked.status, 429); assert.equal(locked.data.error, 'locked');
  const row = await app.DB.prepare('SELECT locked_until FROM user_totp').first();
  assert.ok(Math.abs(row.locked_until - (now() + 900)) < 5);
  // expired challenge
  await app.DB.prepare('UPDATE user_totp SET locked_until = 0, failures = 0').run();
  await app.DB.prepare('UPDATE login_challenges SET expires_at = ?').bind(now() - 1).run();
  assert.equal((await cl('POST', '/api/v1/auth/2fa', { body: { challenge: r.data.challenge, code: recovery[1] } })).status, 401);
  // disable requires password + code
  assert.equal((await s.u('POST', '/api/v1/me/2fa/disable', { body: { password: 'wrong', code: recovery[2] } })).status, 403);
  assert.equal((await s.u('POST', '/api/v1/me/2fa/disable', { body: { password: 'tfapassword1', code: '123456' } })).status, 403);
  assert.equal((await s.u('POST', '/api/v1/me/2fa/disable', { body: { password: 'tfapassword1', code: recovery[2] } })).status, 200);
  assert.equal((await s.u('GET', '/api/v1/me')).data.user.twofa, false);
});

test('admin API is 404 until the admin enables 2FA', async () => {
  const app = await makeApp({ ADMIN_EMAILS: 'boss@peerova.test' });
  const u = app.client();
  const su = await u('POST', '/api/v1/auth/signup', { body: { email: 'boss@peerova.test', password: 'bosspassword1' } });
  assert.equal((await u('GET', '/api/v1/me')).data.user.is_admin, false, 'unverified email never counts as admin');
  await app.verifyEmail(su.data.user.id, 'boss@peerova.test');
  const me = await u('GET', '/api/v1/me');
  assert.equal(me.data.user.is_admin, true); assert.equal(me.data.user.twofa, false);
  assert.equal((await u('GET', '/api/v1/admin/overview')).status, 404);
  await app.enable2fa(u);
  assert.equal((await u('GET', '/api/v1/admin/overview')).status, 200);
});

test('sessions: rotation on login, list, revoke one, sign out all, idle + absolute expiry', async () => {
  const app = await makeApp();
  const s = await app.signup('sess@peerova.test', 'sesspassword1');
  const before = s.u.cookie();
  // logging in again from the same browser rotates the id: the old cookie stops working
  await s.u('POST', '/api/v1/auth/login', { body: { email: 'sess@peerova.test', password: 'sesspassword1' } });
  assert.notEqual(s.u.cookie(), before);
  assert.equal((await app.call('GET', '/api/v1/me', { cookie: before })).status, 401);
  const other = app.client();
  await other('POST', '/api/v1/auth/login', { body: { email: 'sess@peerova.test', password: 'sesspassword1' } });
  const third = app.client();
  await third('POST', '/api/v1/auth/login', { body: { email: 'sess@peerova.test', password: 'sesspassword1' } });
  let list = await s.u('GET', '/api/v1/me/sessions');
  assert.equal(list.data.sessions.length, 3);
  assert.equal(list.data.sessions.filter((x) => x.current).length, 1);
  const target = list.data.sessions.find((x) => !x.current);
  assert.equal((await s.u('POST', `/api/v1/me/sessions/${target.id}/revoke`, { body: {} })).status, 200);
  list = await s.u('GET', '/api/v1/me/sessions');
  assert.equal(list.data.sessions.length, 2);
  assert.equal((await s.u('POST', '/api/v1/me/sessions/revoke-all', { body: {} })).status, 200);
  assert.equal((await other('GET', '/api/v1/me')).status, 401);
  assert.equal((await third('GET', '/api/v1/me')).status, 401);
  assert.equal((await s.u('GET', '/api/v1/me')).status, 200, 'current device kept');
  // idle 7 days
  await app.DB.prepare('UPDATE sessions SET last_seen = ?').bind(now() - 8 * 86400).run();
  assert.equal((await s.u('GET', '/api/v1/me')).status, 401);
  // absolute 30 days
  await s.u('POST', '/api/v1/auth/login', { body: { email: 'sess@peerova.test', password: 'sesspassword1' } });
  const exp = await app.DB.prepare('SELECT MAX(expires_at) AS e FROM sessions').first();
  assert.ok(Math.abs(exp.e - (now() + 30 * 86400)) < 5);
});

test('alerts: new-device sign-in email (not on first device) and admin-action emails to admins', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env, ADMIN_EMAILS: 'admin@peerova.test' });
  try {
    const admin = await app.signup('admin@peerova.test');
    const user = await app.signup('alert@peerova.test', 'alertpassword1');
    await app.flush(); smtp.messages.length = 0;
    // same device as signup: no alert
    await app.client()('POST', '/api/v1/auth/login', { ip: '10.0.0.99', body: { email: 'alert@peerova.test', password: 'alertpassword1' }, headers: { 'user-agent': 'UA-1' } });
    await app.flush();
    const n1 = smtp.messages.filter((m) => m.to[0] === 'alert@peerova.test').length;
    await app.client()('POST', '/api/v1/auth/login', { ip: '10.0.0.99', body: { email: 'alert@peerova.test', password: 'alertpassword1' }, headers: { 'user-agent': 'UA-1' } });
    await app.flush();
    const n2 = smtp.messages.filter((m) => m.to[0] === 'alert@peerova.test').length;
    assert.equal(n2, n1, 'known device => no second alert');
    assert.ok(smtp.messages.some((m) => m.to[0] === 'alert@peerova.test' && /new sign-in/.test(decodeHeader(header(m.raw, 'Subject')))));
    smtp.messages.length = 0;
    await admin.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'extend', days: 7 } });
    await app.flush();
    assert.ok(smtp.messages.some((m) => m.to[0] === 'admin@peerova.test' && /admin\.license\.extend/.test(decodeHeader(header(m.raw, 'Subject')))));
  } finally { await smtp.close(); }
});
