import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, mid } from './helpers.mjs';

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const lease = (app, key, m) => app.call('POST', '/api/v1/lease', { body: { key, mid: m } });

test('profile update, change password (other sessions dropped), notifications', async () => {
  const app = await makeApp();
  const { u, licenseId } = await app.signup('me@game.vn', 'oldpassword1');
  const other = app.client();
  assert.equal((await other('POST', '/api/v1/auth/login', { body: { email: 'me@game.vn', password: 'oldpassword1' } })).status, 200);

  assert.equal((await u('POST', '/api/v1/me', { body: { name: 'Minh' } })).data.user.name, 'Minh');
  assert.equal((await u('POST', '/api/v1/me/password', { body: { current: 'wrong', password: 'newpassword1' } })).status, 403);
  assert.equal((await u('POST', '/api/v1/me/password', { body: { current: 'oldpassword1', password: 'short' } })).status, 400);
  assert.equal((await u('POST', '/api/v1/me/password', { body: { current: 'oldpassword1', password: 'newpassword1' } })).status, 200);
  assert.equal((await u('GET', '/api/v1/me')).status, 200, 'current session kept');
  assert.equal((await other('GET', '/api/v1/me')).status, 401, 'other sessions revoked');
  const v = app.client();
  assert.equal((await v('POST', '/api/v1/auth/login', { body: { email: 'me@game.vn', password: 'newpassword1' } })).status, 200);

  // expiry notification
  await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() + 2 * DAY, licenseId).run();
  let d = await u('GET', '/api/v1/dashboard');
  assert.ok(d.data.notifications.some((n) => n.type === 'expiring' && n.days_left === 2));
  await app.DB.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').bind(now() - 10, licenseId).run();
  d = await u('GET', '/api/v1/dashboard');
  assert.ok(d.data.notifications.some((n) => n.type === 'expired'));
});

test('invoice: owner and admin can read, others cannot', async () => {
  const app = await makeApp({ INVOICE_SELLER_NAME: 'PEEROVA Co.' });
  const s = await app.signup('buyer@game.vn');
  const o = (await s.u('POST', '/api/v1/orders', { body: { license_id: s.licenseId, plan: 'indie', months: 1, currency: 'VND' } })).data.order;
  const inv = await s.u('GET', `/api/v1/orders/${o.code}/invoice`);
  assert.equal(inv.status, 200);
  assert.equal(inv.data.seller.name, 'PEEROVA Co.');
  assert.equal(inv.data.buyer.email, 'buyer@game.vn');
  assert.equal(inv.data.order.amount, 49000);
  const x = await app.signup('stranger@game.vn');
  assert.equal((await x.u('GET', `/api/v1/orders/${o.code}/invoice`)).status, 404);
  const admin = await app.signup('admin@peerova.test');
  assert.equal((await admin.u('GET', `/api/v1/orders/${o.code}/invoice`)).status, 200);
  assert.equal((await app.call('GET', `/api/v1/orders/${o.code}/invoice`)).status, 401);
});

test('admin users: create, detail/read-only view, suspend, reset link, delete', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const user = await app.signup('player@game.vn', 'playerpass1');
  const plain = app.client();
  await plain('POST', '/api/v1/auth/login', { body: { email: 'player@game.vn', password: 'playerpass1' } });

  // non-admin blocked from every new admin endpoint
  for (const [m, p] of [['GET', `/api/v1/admin/users/${user.data.user.id}`], ['POST', `/api/v1/admin/users/${user.data.user.id}`], ['POST', '/api/v1/admin/users'],
    ['DELETE', `/api/v1/admin/users/${user.data.user.id}`], ['GET', '/api/v1/admin/plans'], ['POST', '/api/v1/admin/plans'], ['GET', '/api/v1/admin/payments'],
    ['GET', `/api/v1/admin/licenses/${user.licenseId}/activations`], ['POST', '/api/v1/admin/activations/1'], ['POST', '/api/v1/admin/orders/1/refund']]) {
    assert.equal((await user.u(m, p, { body: m === 'GET' ? undefined : {} })).status, 404, `${m} ${p}`);
  }

  let r = await admin.u('POST', '/api/v1/admin/users', { body: { email: 'new@studio.vn', name: 'New', with_trial: true } });
  assert.equal(r.status, 201);
  assert.match(r.data.reset_url, /^https:\/\/peerova\.test\/reset\?token=/);
  assert.match(r.data.trial_key, /^PVA-/);
  const newId = r.data.user.id;
  // reset link sets a password once
  const token = new URL(r.data.reset_url).searchParams.get('token');
  const anon = app.client();
  assert.equal((await anon('POST', '/api/v1/auth/reset', { body: { token, password: 'brandnewpass' } })).status, 200);
  assert.equal((await anon('POST', '/api/v1/auth/reset', { body: { token, password: 'brandnewpass2' } })).status, 400, 'single use');
  assert.equal((await anon('POST', '/api/v1/auth/login', { body: { email: 'new@studio.vn', password: 'brandnewpass' } })).status, 200);

  // read-only view of a user
  r = await admin.u('GET', `/api/v1/admin/users/${user.data.user.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.view.projects[0].licenses[0].id, user.licenseId);
  assert.ok(r.data.user.active_sessions >= 2);

  // suspend: sessions killed, login refused, lease unaffected (license still valid)
  r = await admin.u('POST', `/api/v1/admin/users/${user.data.user.id}`, { body: { action: 'suspend' } });
  assert.equal(r.data.user.disabled, 1);
  assert.equal((await plain('GET', '/api/v1/me')).status, 401);
  assert.equal((await app.client()('POST', '/api/v1/auth/login', { body: { email: 'player@game.vn', password: 'playerpass1' } })).status, 403);
  assert.equal((await admin.u('POST', `/api/v1/admin/users/${user.data.user.id}`, { body: { action: 'unsuspend' } })).data.user.disabled, 0);
  r = await admin.u('POST', `/api/v1/admin/users/${user.data.user.id}`, { body: { action: 'reset_link' } });
  assert.match(r.data.reset_url, /token=/);
  r = await admin.u('POST', `/api/v1/admin/users/${user.data.user.id}`, { body: { action: 'update', name: 'Renamed' } });
  assert.equal(r.data.user.name, 'Renamed');
  assert.equal((await admin.u('POST', `/api/v1/admin/users/${admin.data.user.id}`, { body: { action: 'suspend' } })).status, 400);

  // delete: allowed without paid orders, removes licenses too
  assert.equal((await admin.u('DELETE', `/api/v1/admin/users/${newId}`, { body: {} })).status, 200);
  assert.equal((await admin.u('GET', `/api/v1/admin/users/${newId}`)).status, 404);
  const lics = (await app.DB.prepare('SELECT id FROM licenses WHERE user_id = ?').bind(newId).all()).results;
  assert.equal(lics.length, 0);
  const auditLog = await admin.u('GET', '/api/v1/admin/audit?q=admin.user');
  assert.ok(auditLog.data.entries.length >= 5);
});

test('admin machines: view activations, kick frees the slot, revoke blocks', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const user = await app.signup('srv@game.vn');
  assert.equal((await lease(app, user.key, mid(1))).status, 200);
  assert.equal((await lease(app, user.key, mid(2))).data.error, 'server_limit');
  let r = await admin.u('GET', `/api/v1/admin/licenses/${user.licenseId}/activations`);
  assert.equal(r.data.activations.length, 1);
  const a = r.data.activations[0];
  assert.equal((await admin.u('POST', `/api/v1/admin/activations/${a.id}`, { body: { action: 'kick' } })).status, 200);
  assert.equal((await lease(app, user.key, mid(2))).status, 200, 'slot freed');
  r = await admin.u('GET', `/api/v1/admin/licenses/${user.licenseId}/activations`);
  const b = r.data.activations[0];
  await admin.u('POST', `/api/v1/admin/activations/${b.id}`, { body: { action: 'revoke' } });
  assert.equal((await lease(app, user.key, mid(2))).data.error, 'revoked');
  await admin.u('POST', `/api/v1/admin/licenses/${user.licenseId}`, { body: { action: 'set_limits', srv: 2, ccu: 99 } });
  assert.equal((await lease(app, user.key, mid(3))).status, 200);
});

test('admin plans editor is stored in DB and drives pricing + orders', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  let r = await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { vnd: 250000, usd: 10, srv: 4 } } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.plans.indie.vnd, 250000);
  r = await app.call('GET', '/api/v1/plans');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.plans.indie.vnd, 250000);
  assert.equal(r.data.plans.indie.srv, 4);
  assert.equal(r.data.plans.studio.vnd, 399000, 'untouched plans keep defaults');
  assert.equal(r.data.plans.pro.vnd, 129000);
  r = await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { ccu: 250 }, pro: { vnd: 140000 } } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.plans.indie.vnd, 250000, 'a partial edit preserves the earlier price');
  assert.equal(r.data.plans.indie.usd, 10);
  assert.equal(r.data.plans.indie.srv, 4);
  assert.equal(r.data.plans.indie.ccu, 250);
  r = await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { ccu: 300 } } } });
  assert.equal(r.data.plans.pro.vnd, 140000, 'a later edit preserves another plan override');
  const user = await app.signup('p@game.vn');
  const o = await user.u('POST', '/api/v1/orders', { body: { license_id: user.licenseId, plan: 'indie', months: 12, currency: 'USD' } });
  assert.equal(o.data.order.amount, 10000);
  assert.equal((await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { vnd: -5 } } } })).status, 400);
  assert.equal((await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { hacker: { vnd: 1 } } } })).status, 400);
  r = await admin.u('POST', '/api/v1/admin/plans', { body: { reset: true } });
  assert.equal(r.data.plans.indie.vnd, 49000);
});

test('admin plan edits reject malformed prices and preserve explicit zero', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const url = '/api/v1/admin/plans';
  assert.equal((await admin.u('POST', url, { body: { plans: { indie: { vnd: 50000, usd: 3 } } } })).status, 200);
  for (const vnd of [null, '', ' ', false, true, [], {}, -1, 0.5]) {
    const r = await admin.u('POST', url, { body: { plans: { indie: { vnd } } } });
    assert.equal(r.status, 400, `reject ${JSON.stringify(vnd)}`);
    assert.equal(r.data.error, 'bad_plans');
    assert.equal(r.data.field, 'indie.vnd');
  }
  assert.equal((await admin.u('POST', url, { body: { plans: null } })).status, 400);
  assert.equal((await admin.u('POST', url, { body: { plans: { indie: { buyable: 'false' } } } })).status, 400);
  let r = await app.call('GET', '/api/v1/plans');
  assert.equal(r.data.plans.indie.vnd, 50000, 'failed saves leave the prior valid price intact');
  const etag = r.headers.get('etag');
  r = await admin.u('POST', url, { body: { plans: { indie: { vnd: 0, usd: 0 } } } });
  assert.equal(r.status, 200);
  r = await app.call('GET', '/api/v1/plans', { headers: { 'if-none-match': etag } });
  assert.equal(r.status, 200, 'the old ETag cannot conceal a new admin price');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.data.plans.indie.vnd, 0);
  assert.equal(r.data.plans.indie.usd, 0);
});

test('admin orders: filter by provider/status, refund with note shortens license, payments list', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const user = await app.signup('pay@game.vn');
  const o = (await user.u('POST', '/api/v1/orders', { body: { license_id: user.licenseId, plan: 'indie', months: 1, currency: 'VND' } })).data.order;
  const o2 = (await user.u('POST', '/api/v1/orders', { body: { license_id: user.licenseId, plan: 'indie', months: 1, currency: 'VND' } })).data.order;
  await app.call('POST', '/api/v1/pay/sepay/webhook', { headers: { authorization: 'Apikey sepay-test-key' }, body: { id: 77, transferType: 'in', transferAmount: 49000, content: `PEEROVA ${o.code}` } });
  await admin.u('POST', `/api/v1/admin/orders/${o2.code}/mark-paid`, { body: {} });
  let r = await admin.u('GET', '/api/v1/admin/orders?provider=sepay');
  assert.deepEqual(r.data.orders.map((x) => x.code), [o.code]);
  r = await admin.u('GET', '/api/v1/admin/orders?status=paid&provider=manual');
  assert.deepEqual(r.data.orders.map((x) => x.code), [o2.code]);
  r = await admin.u('GET', '/api/v1/admin/orders?q=pay@game');
  assert.equal(r.data.orders.length, 2);
  const before = (await app.DB.prepare('SELECT expires_at FROM licenses WHERE id = ?').bind(user.licenseId).first()).expires_at;
  assert.equal((await admin.u('POST', `/api/v1/admin/orders/${o2.code}/refund`, { body: {} })).status, 400, 'note required');
  r = await admin.u('POST', `/api/v1/admin/orders/${o2.code}/refund`, { body: { note: 'customer request', shorten_license: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.license.expires_at, before - 30 * DAY);
  const ord = await app.DB.prepare('SELECT * FROM orders WHERE code = ?').bind(o2.code).first();
  assert.equal(ord.status, 'refunded'); assert.equal(ord.note, 'customer request');
  // a late webhook for a refunded order does not re-extend
  const w = await app.call('POST', '/api/v1/pay/sepay/webhook', { headers: { authorization: 'Apikey sepay-test-key' }, body: { id: 78, transferType: 'in', transferAmount: 49000, content: `PEEROVA ${o2.code}` } });
  assert.equal(w.data.result, 'order_refunded');
  r = await admin.u('GET', '/api/v1/admin/payments?provider=sepay');
  assert.equal(r.data.payments.length, 2);
  const ov = await admin.u('GET', '/api/v1/admin/overview');
  assert.equal(ov.data.mrr_vnd, 49000);
  assert.equal(ov.data.paying_users, 1);
  assert.equal(ov.data.conversion_trial_to_paid, 0.5);
  assert.equal(ov.data.licenses_by_plan.indie, 1);
});
