// Project rename / delete (owner) and admin rename / force delete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeSmtp, decodeHeader, header } from './fake-smtp.mjs';
import { makeApp } from './helpers.mjs';

const lic = (app, id) => app.DB.prepare('SELECT * FROM licenses WHERE id = ?').bind(id).first();

test('rename: 1–60 chars, trimmed, owner only, audited', async () => {
  const app = await makeApp();
  const s = await app.signup('ren@peerova.test');
  const pid = s.data.project.id;
  let r = await s.u('PATCH', `/api/v1/projects/${pid}`, { body: { name: '  Máy chủ Minecraft  ' } });
  assert.equal(r.status, 200); assert.equal(r.data.project.name, 'Máy chủ Minecraft');
  r = await s.u('POST', `/api/v1/projects/${pid}`, { body: { name: 'Game EU' } });
  assert.equal(r.data.project.name, 'Game EU');
  for (const name of ['', '   ', 'x'.repeat(61), 42]) assert.equal((await s.u('POST', `/api/v1/projects/${pid}`, { body: { name } })).status, 400, String(name));
  const other = await app.signup('other@peerova.test');
  assert.equal((await other.u('POST', `/api/v1/projects/${pid}`, { body: { name: 'mine' } })).status, 404);
  assert.equal((await app.call('POST', `/api/v1/projects/${pid}`, { body: { name: 'anon' }, headers: { 'x-peerova-csrf': '1' } })).status, 401);
  // CSRF required
  assert.equal((await app.call('POST', `/api/v1/projects/${pid}`, { body: { name: 'x' }, cookie: s.u.cookie(), headers: { 'x-peerova-csrf': '0' } })).status, 403);
  const a = await app.DB.prepare("SELECT detail FROM audit_log WHERE action = 'project.rename' ORDER BY id DESC LIMIT 1").first();
  assert.deepEqual(JSON.parse(a.detail), { from: 'Máy chủ Minecraft', to: 'Game EU' });
});

test('delete a trial-only project: licenses revoked, pending orders cancelled, rooms removed, email notice', async () => {
  const smtp = await startFakeSmtp();
  const app = await makeApp({ ...smtp.env, RL_LOBBY: '1000' });
  try {
    const s = await app.signup('del@peerova.test');
    const pid = s.data.project.id;
    const lease = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } })).data.lease;
    const room = await app.call('POST', '/api/v1/lobby/upsert', { body: { app: pid, ticket: 'pvt_' + 'k'.repeat(40), public: true, max: 10, name: 'r' }, headers: { authorization: `Lease ${lease}` } });
    assert.equal(room.status, 200);
    const ord = await s.u('POST', '/api/v1/orders', { body: { license_id: s.licenseId, plan: 'indie', months: 1, currency: 'VND' } });
    assert.equal(ord.status, 201);
    assert.equal((await s.u('DELETE', `/api/v1/projects/${pid}`, { body: { confirm: 'wrong name' } })).status, 400, 'typed name must match');
    const other = await app.signup('notowner@peerova.test');
    assert.equal((await other.u('DELETE', `/api/v1/projects/${pid}`, { body: { confirm: s.data.project.name } })).status, 404, 'non-owner');
    await app.flush(); smtp.messages.length = 0;
    const r = await s.u('DELETE', `/api/v1/projects/${pid}`, { body: { confirm: s.data.project.name } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data, { ok: true, licenses_revoked: 1, orders_cancelled: 1, lobbies_removed: 1 });
    assert.equal((await lic(app, s.licenseId)).status, 'revoked');
    assert.equal((await app.DB.prepare('SELECT status FROM orders WHERE code = ?').bind(ord.data.order.code).first()).status, 'cancelled');
    assert.equal((await app.DB.prepare('SELECT COUNT(*) AS n FROM lobbies WHERE app = ?').bind(pid).first()).n, 0);
    assert.equal((await app.call('GET', `/api/v1/lobby/resolve?code=${room.data.code}`)).status, 404);
    assert.equal(await app.DB.prepare('SELECT id FROM projects WHERE id = ?').bind(pid).first(), null);
    assert.equal((await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } })).status !== 200, true, 'revoked key no longer leases');
    const d = await s.u('GET', '/api/v1/dashboard');
    assert.equal(d.data.projects.length, 0, 'zero projects is fine');
    assert.equal((await s.u('POST', '/api/v1/projects', { body: { name: 'fresh' } })).status, 201, '+ Project still works');
    await app.flush();
    assert.ok(smtp.messages.some((m) => m.to.includes('del@peerova.test') && /project deleted/i.test(decodeHeader(header(m.raw, 'Subject')))));
    assert.ok(await app.DB.prepare("SELECT id FROM audit_log WHERE action = 'project.delete' AND target = ?").bind(pid).first());
  } finally { await smtp.close(); }
});

test('delete is refused while a paid license is active; allowed after expiry; admin can force with typed name', async () => {
  const app = await makeApp();
  const s = await app.signup('paid@peerova.test');
  const admin = await app.signup('admin@peerova.test');
  const pid = s.data.project.id, name = s.data.project.name;
  await app.DB.prepare("UPDATE licenses SET plan = 'pro', expires_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000) + 30 * 86400, s.licenseId).run();
  const r = await s.u('DELETE', `/api/v1/projects/${pid}`, { body: { confirm: name } });
  assert.equal(r.status, 409); assert.deepEqual(r.data, { error: 'project_has_paid_license' });
  assert.equal((await lic(app, s.licenseId)).status, 'active');
  // admin: rename + force delete (non-admins get 404 on the admin API)
  assert.equal((await s.u('DELETE', `/api/v1/admin/projects/${pid}`, { body: { confirm: name, force: true } })).status, 404);
  assert.equal((await admin.u('POST', `/api/v1/admin/projects/${pid}`, { body: { name: 'Renamed by admin' } })).data.project.name, 'Renamed by admin');
  assert.equal((await admin.u('DELETE', `/api/v1/admin/projects/${pid}`, { body: { confirm: 'Renamed by admin' } })).status, 409, 'admin also needs force');
  assert.equal((await admin.u('DELETE', `/api/v1/admin/projects/${pid}`, { body: { confirm: 'nope', force: true } })).status, 400);
  const f = await admin.u('DELETE', `/api/v1/admin/projects/${pid}`, { body: { confirm: 'Renamed by admin', force: true } });
  assert.equal(f.status, 200); assert.equal(f.data.licenses_revoked, 1);
  assert.equal((await lic(app, s.licenseId)).status, 'revoked');
  const a = await app.DB.prepare("SELECT actor, detail FROM audit_log WHERE action = 'admin.project.delete'").first();
  assert.equal(a.actor, 'admin@peerova.test'); assert.equal(JSON.parse(a.detail).force, true);
  // an expired paid license does not block deletion
  const s2 = await app.signup('expired@peerova.test');
  await app.DB.prepare("UPDATE licenses SET plan = 'studio', expires_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000) - 10, s2.licenseId).run();
  assert.equal((await s2.u('DELETE', `/api/v1/projects/${s2.data.project.id}`, { body: { confirm: s2.data.project.name } })).status, 200);
});
