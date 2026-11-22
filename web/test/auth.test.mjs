import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './helpers.mjs';

test('signup validation, duplicate email, login, logout', async () => {
  const app = await makeApp();
  const u = app.client();
  assert.equal((await u('POST', '/api/v1/auth/signup', { body: { email: 'bad', password: 'longenough1' } })).status, 400);
  assert.equal((await u('POST', '/api/v1/auth/signup', { body: { email: 'a@b.vn', password: 'short' } })).status, 400);
  const s = await u('POST', '/api/v1/auth/signup', { body: { email: 'Tuan@Game.VN', password: 'longenough1' } });
  assert.equal(s.status, 201);
  const sc = s.headers.get('set-cookie');
  assert.match(sc, /peerova_session=/);
  assert.match(sc, /HttpOnly/); assert.match(sc, /Secure/); assert.match(sc, /SameSite=Lax/);
  assert.equal((await app.client()('POST', '/api/v1/auth/signup', { body: { email: 'tuan@game.vn', password: 'longenough1' } })).status, 409);

  assert.equal((await u('GET', '/api/v1/me')).data.user.email, 'tuan@game.vn');
  assert.equal((await u('POST', '/api/v1/auth/logout', { body: {} })).status, 200);
  assert.equal((await u('GET', '/api/v1/me')).status, 401);

  const v = app.client();
  assert.equal((await v('POST', '/api/v1/auth/login', { body: { email: 'tuan@game.vn', password: 'wrong-password' } })).status, 401);
  const ok = await v('POST', '/api/v1/auth/login', { body: { email: 'TUAN@game.vn', password: 'longenough1' } });
  assert.equal(ok.status, 200);
  assert.equal((await v('GET', '/api/v1/dashboard')).status, 200);
});

test('login is rate limited per IP', async () => {
  const app = await makeApp();
  await app.signup('rl@game.vn');
  const ip = '203.0.113.9';
  for (let i = 0; i < 10; i++) {
    const r = await app.call('POST', '/api/v1/auth/login', { ip, headers: { 'x-peerova-csrf': '1' }, body: { email: `nobody${i}@game.vn`, password: 'whatever123' } });
    assert.equal(r.status, 401);
  }
  const r = await app.call('POST', '/api/v1/auth/login', { ip, headers: { 'x-peerova-csrf': '1' }, body: { email: 'rl@game.vn', password: 'correct horse battery' } });
  assert.equal(r.status, 429);
  assert.ok(r.headers.get('retry-after'));
  // Other IPs unaffected.
  const r2 = await app.call('POST', '/api/v1/auth/login', { ip: '203.0.113.10', headers: { 'x-peerova-csrf': '1' }, body: { email: 'rl@game.vn', password: 'correct horse battery' } });
  assert.equal(r2.status, 200);
});

test('dashboard APIs require a valid session', async () => {
  const app = await makeApp();
  const { licenseId } = await app.signup('owner@game.vn');
  for (const [m, p] of [['GET', '/api/v1/dashboard'], ['GET', '/api/v1/me'], ['GET', '/api/v1/usage'], ['GET', '/api/v1/orders'],
    ['GET', `/api/v1/licenses/${licenseId}/activations`], ['POST', `/api/v1/licenses/${licenseId}/regenerate`], ['POST', '/api/v1/orders']]) {
    const r = await app.call(m, p, { headers: { 'x-peerova-csrf': '1' }, body: m === 'POST' ? {} : undefined });
    assert.equal(r.status, 401, `${m} ${p}`);
    const f = await app.call(m, p, { cookie: 'peerova_session=forged-token', headers: { 'x-peerova-csrf': '1' }, body: m === 'POST' ? {} : undefined });
    assert.equal(f.status, 401, `forged ${m} ${p}`);
  }
  // Another user cannot touch my license.
  const other = await app.signup('other@game.vn');
  assert.equal((await other.u('POST', `/api/v1/licenses/${licenseId}/regenerate`, { body: {} })).status, 404);
  assert.equal((await other.u('GET', `/api/v1/licenses/${licenseId}/activations`)).status, 404);
  // Expired session rejected.
  await app.DB.prepare('UPDATE sessions SET expires_at = 1').run();
  assert.equal((await other.u('GET', '/api/v1/me')).status, 401);
});

test('CSRF: mutations need JSON content type + custom header + same origin', async () => {
  const app = await makeApp();
  const { u } = await app.signup('csrf@game.vn');
  const cookie = u.cookie();
  let r = await app.call('POST', '/api/v1/projects', { cookie, body: { name: 'x' } }); // no custom header
  assert.equal(r.status, 403);
  r = await app.call('POST', '/api/v1/projects', { cookie, raw: 'name=x', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-peerova-csrf': '1' } });
  assert.equal(r.status, 415);
  r = await app.call('POST', '/api/v1/projects', { cookie, body: { name: 'x' }, headers: { 'x-peerova-csrf': '1', origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  r = await app.call('POST', '/api/v1/projects', { cookie, body: { name: 'Game 2' }, headers: { 'x-peerova-csrf': '1', origin: 'https://peerova.test' } });
  assert.equal(r.status, 201);
  assert.match(r.data.license.key, /^PVA-/);
  const d = await u('GET', '/api/v1/dashboard');
  assert.equal(d.data.projects.length, 2);
  assert.equal(d.data.projects[1].licenses[0].plan, 'none');
});

test('admin endpoints are admin-only', async () => {
  const app = await makeApp();
  const user = await app.signup('user@game.vn');
  const admin = await app.signup('admin@peerova.test');
  assert.equal(admin.data.user.is_admin, true);
  const paths = ['/api/v1/admin/overview', '/api/v1/admin/users', '/api/v1/admin/licenses', '/api/v1/admin/orders', '/api/v1/admin/audit'];
  for (const p of paths) {
    assert.equal((await app.call('GET', p)).status, 404, p);
    assert.equal((await user.u('GET', p)).status, 404, p);
    assert.equal((await admin.u('GET', p)).status, 200, p);
  }
  assert.equal((await user.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'extend', days: 30 } })).status, 404);
  assert.equal((await user.u('POST', '/api/v1/admin/licenses', { body: { email: 'user@game.vn', plan: 'studio', days: 30 } })).status, 404);

  // Admin actions work and are audited.
  let r = await admin.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'set_plan', plan: 'studio' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.license.srv, 15);
  r = await admin.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'extend', days: 30 } });
  assert.ok(r.data.license.expires_at > Date.now() / 1000 + 43 * 86400);
  r = await admin.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'revoke' } });
  assert.equal(r.data.license.status, 'revoked');
  r = await app.call('POST', '/api/v1/lease', { body: { key: user.key, mid: 'abcdef0123456789' } });
  assert.equal(r.data.error, 'revoked');
  r = await admin.u('POST', '/api/v1/admin/licenses', { body: { email: 'user@game.vn', plan: 'enterprise', days: 365, srv: 50, ccu: 50000, note: 'deal' } });
  assert.equal(r.status, 201);
  const lr = await app.call('POST', '/api/v1/lease', { body: { key: r.data.key, mid: 'abcdef0123456789' } });
  assert.equal(lr.status, 200);
  const search = await admin.u('GET', '/api/v1/admin/licenses?q=user@game');
  assert.equal(search.data.licenses.length, 2);
  const byKey = await admin.u('GET', '/api/v1/admin/licenses?q=' + encodeURIComponent(r.data.key));
  assert.equal(byKey.data.licenses.length, 1);
  const auditLog = await admin.u('GET', '/api/v1/admin/audit');
  assert.ok(auditLog.data.entries.some((e) => e.action === 'admin.license.revoke' && e.actor === 'admin@peerova.test'));
});
