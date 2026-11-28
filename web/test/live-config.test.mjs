// Capacity and site edits remain live; historical prices and trial durations cannot return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { makeApp } from './helpers.mjs';
import { FREE_EXPIRES_AT } from '../src/plans.js';

const now = () => Math.floor(Date.now() / 1000);

test('legacy trial duration edits cannot create a timed starter license', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  assert.equal((await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { trial: { days: 30 } } } })).status, 200);
  assert.equal((await app.call('GET', '/api/v1/plans')).data.plans.trial, undefined, 'legacy trial is not advertised');
  const s = await app.signup('newbie@peerova.test');
  const lic = await app.DB.prepare('SELECT expires_at FROM licenses WHERE id = ?').bind(s.licenseId).first();
  assert.equal(lic.expires_at, FREE_EXPIRES_AT, 'duration edits cannot reintroduce a trial deadline');
});

test('capacity edits refresh plans ETags while VND/USD stay zero at activation', async () => {
  const app = await makeApp();
  const admin = await app.signup('admin@peerova.test');
  const b = await app.signup('buyer@peerova.test');
  let p = await app.call('GET', '/api/v1/plans');
  assert.equal(p.headers.get('cache-control'), 'no-store');
  const etag = p.headers.get('etag');
  assert.match(etag, /^W\/"p-[0-9a-f]{20}"$/);
  assert.equal((await app.call('GET', '/api/v1/plans', { headers: { 'if-none-match': etag } })).status, 304);
  assert.equal((await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { vnd: 77000, usd: 3 } } } })).status, 400, 'paid pricing cannot return through admin');
  await admin.u('POST', '/api/v1/admin/plans', { body: { plans: { indie: { srv: 4, ccu: 270, vnd: 0, usd: 0 } } } });
  p = await app.call('GET', '/api/v1/plans', { headers: { 'if-none-match': etag } });
  assert.equal(p.status, 200, 'ETag changes with the content');
  assert.equal(p.data.plans.indie.vnd, 0); assert.equal(p.data.plans.indie.usd, 0);
  assert.equal(p.data.plans.indie.srv, 4); assert.equal(p.data.plans.indie.ccu, 270);
  const o = await b.u('POST', '/api/v1/orders', { body: { license_id: b.licenseId, plan: 'indie', months: 1, currency: 'VND' } });
  assert.equal(o.data.order.amount, 0);
  assert.equal(o.data.payment, null);
  assert.deepEqual([o.data.license.srv, o.data.license.ccu], [4, 270]);
  const u = await b.u('POST', '/api/v1/orders', { body: { license_id: b.licenseId, plan: 'indie', months: 12, currency: 'USD' } });
  assert.equal(u.data.order.amount, 0, 'USD annual compatibility requests activate for free too');
  assert.equal(u.data.payment, null);
});

test('site info (contact / invoice seller) is admin-editable with env fallback', async () => {
  const app = await makeApp({ CONTACT_EMAIL: 'env@peerova.test' });
  const admin = await app.signup('admin@peerova.test');
  const user = await app.signup('someone@peerova.test');
  assert.equal((await user.u('GET', '/api/v1/admin/settings/site')).status, 404);
  let v = (await admin.u('GET', '/api/v1/admin/settings/site')).data;
  assert.deepEqual(v.fields.contact_email, { value: 'env@peerova.test', source: 'env', env: 'CONTACT_EMAIL' });
  assert.equal((await admin.u('POST', '/api/v1/admin/settings/site', { body: { fields: { contact_email: 'not-an-email' } } })).status, 400);
  assert.equal((await admin.u('POST', '/api/v1/admin/settings/site', { body: { fields: { support_url: 'http://x' } } })).status, 400);
  assert.equal((await admin.u('POST', '/api/v1/admin/settings/site', { body: { fields: { evil: 'x' } } })).status, 400);
  const r = await admin.u('POST', '/api/v1/admin/settings/site', { body: { fields: { contact_email: 'sales@peerova.test', seller_name: 'Công ty Peerova', seller_tax_id: '0312345678', support_url: 'https://support.peerova.test' } } });
  assert.equal(r.status, 200); assert.deepEqual(r.data.changed, ['contact_email', 'seller_name', 'seller_tax_id', 'support_url']);
  const pl = (await app.call('GET', '/api/v1/plans')).data;
  assert.equal(pl.contact, 'sales@peerova.test'); assert.equal(pl.support_url, 'https://support.peerova.test');
  const o = (await user.u('POST', '/api/v1/orders', { body: { license_id: user.licenseId, plan: 'pro', months: 1, currency: 'VND' } })).data.order;
  const inv = (await user.u('GET', `/api/v1/orders/${o.code}/invoice`)).data;
  assert.equal(inv.seller.name, 'Công ty Peerova'); assert.equal(inv.seller.tax_id, '0312345678'); assert.equal(inv.seller.email, 'sales@peerova.test');
  // clearing falls back to env
  await admin.u('POST', '/api/v1/admin/settings/site', { body: { fields: { contact_email: null } } });
  assert.equal((await app.call('GET', '/api/v1/plans')).data.contact, 'env@peerova.test');
  assert.ok(await app.DB.prepare("SELECT id FROM audit_log WHERE action = 'admin.site.update'").first());
});

test('every static plan number on public pages is bound to a /api/v1/plans field', async () => {
  const app = await makeApp();
  const plans = (await app.call('GET', '/api/v1/plans')).data.plans;
  const pub = new URL('../public/', import.meta.url);
  let n = 0;
  for (const f of readdirSync(pub).filter((x) => x.endsWith('.html'))) {
    const s = readFileSync(new URL(f, pub), 'utf8');
    for (const m of s.matchAll(/data-plan="([a-z]+)\.([a-z]+)">([^<]*)</g)) {
      n++;
      assert.ok(plans[m[1]] && plans[m[1]][m[2]] !== undefined, `${f}: ${m[1]}.${m[2]}`);
      assert.equal(m[3].replace(/[.,]/g, ''), String(plans[m[1]][m[2]]), `${f}: fallback text for ${m[1]}.${m[2]} matches the defaults`);
    }
  }
  assert.ok(n >= 30, `bound numbers: ${n}`);
});
