// Visibility of the "Quản trị / Admin" entry: only admins with 2FA see the link; admins without 2FA get the setup prompt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adminEntry } from '../public/assets/adminlink.js';
import { makeApp } from './helpers.mjs';

test('adminEntry rule', () => {
  assert.equal(adminEntry(null), null);
  assert.equal(adminEntry({ is_admin: false, twofa: true }), null);
  assert.equal(adminEntry({ is_admin: false, twofa: false }), null);
  assert.equal(adminEntry({ is_admin: 'yes', twofa: true }), null);
  assert.equal(adminEntry({ is_admin: true, twofa: false }), 'setup');
  assert.equal(adminEntry({ is_admin: true }), 'setup');
  assert.equal(adminEntry({ is_admin: true, twofa: true }), 'open');
});

test('session/me/dashboard expose is_admin + twofa so the UI can apply the rule; admin API stays 404 without 2FA', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test'); // auto-enrols 2FA
  const user = await app.signup('player@peerova.test');
  const late = await app.signup('late@peerova.test');
  app.env.ADMIN_EMAILS += ', late@peerova.test'; // admin who has not enabled 2FA yet
  const entry = async (u) => {
    const s = (await u('GET', '/api/v1/session')).data.user;
    const m = (await u('GET', '/api/v1/me')).data.user;
    const d = (await u('GET', '/api/v1/dashboard')).data.user;
    assert.deepEqual([adminEntry(m), adminEntry(d)], [adminEntry(s), adminEntry(s)]);
    return adminEntry(s);
  };
  assert.equal(await entry(admin.u), 'open');
  assert.equal(await entry(user.u), null);
  assert.equal(await entry(late.u), 'setup');
  assert.equal((await late.u('GET', '/api/v1/admin/overview')).status, 404);
  assert.equal((await user.u('GET', '/api/v1/admin/overview')).status, 404);
  assert.equal((await admin.u('GET', '/api/v1/admin/overview')).status, 200);
  await app.enable2fa(late.u);
  assert.equal(await entry(late.u), 'open');
});

test('header, mobile menu and dashboard wire the admin entry through adminEntry()', () => {
  const common = readFileSync(new URL('../public/assets/common.js', import.meta.url), 'utf8');
  const dash = readFileSync(new URL('../public/assets/dashboard.js', import.meta.url), 'utf8');
  for (const id of ["id: 'nav-admin'", "id: 'm-admin'", "adminEntry(u) === 'open'"]) assert.ok(common.includes(id), id);
  for (const id of ["id: 'dash-admin'", "adminEntry(state.user) === 'open'", "adminEntry(state.user) === 'setup'", 'Bật 2FA để mở trang quản trị', '#profile']) assert.ok(dash.includes(id), id);
  assert.ok(!/is_admin \? el\('a'/.test(dash), 'no admin link driven by is_admin alone');
});
