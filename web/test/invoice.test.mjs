// Invoice: fixed light document palette (independent of the site theme) + API fields used on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeApp } from './helpers.mjs';

const css = readFileSync(new URL('../public/assets/style.css', import.meta.url), 'utf8');
const hex = (h) => { const v = h.replace('#', ''); const n = v.length === 3 ? v.split('').map((x) => x + x).join('') : v; return [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16)); };
const lum = (rgb) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; const [r, g, b] = rgb.map(f); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(hex(a)), y = lum(hex(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const block = (sel) => { const i = css.indexOf(sel + ' {'); assert.ok(i >= 0, sel); return css.slice(i, css.indexOf('}', i)); };
const token = (b, name) => { const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,6})`).exec(b); assert.ok(m, name); return m[1]; };

test('invoice: item row text contrasts with its background in every theme (fixed light tokens on the card)', () => {
  const inv = block('.invoice');
  for (const t of ['bg-2', 'surface', 'line', 'text', 'text-2', 'muted', 'good', 'warn', 'bad']) token(inv, t);
  assert.match(inv, /color-scheme:\s*light/);
  assert.match(inv, /background:\s*var\(--surface\)/);
  // cells take colours from the card's own tokens, never the theme's dark surface
  const td = block('.invoice table td');
  assert.match(td, /background:\s*var\(--surface\)/); assert.match(td, /color:\s*var\(--text\)/);
  const th = block('.invoice table th');
  assert.match(th, /background:\s*var\(--bg-2\)/);
  const surface = token(inv, 'surface'), bg2 = token(inv, 'bg-2');
  assert.equal(surface.toLowerCase(), '#ffffff');
  assert.ok(contrast(token(inv, 'text'), surface) >= 7, 'item text vs row');
  assert.ok(contrast(token(inv, 'muted'), surface) >= 4.5, 'secondary line vs row');
  assert.ok(contrast(token(inv, 'text-2'), bg2) >= 4.5, 'header text vs header');
  // status badges readable on light
  for (const st of ['paid', 'pending', 'cancelled', 'refunded']) {
    const b = block(`.inv-${st}`);
    const [, fg] = /color:\s*(#[0-9a-f]{6})/i.exec(b), [, bg] = /background:\s*(#[0-9a-f]{6})/i.exec(b);
    assert.ok(contrast(fg, bg) >= 4.5, st);
  }
  // print: white page, site chrome hidden, A4
  const print = css.slice(css.indexOf('@media print {', css.indexOf('invoice / print')));
  assert.match(print, /\.site-header, \.site-footer, \.no-print/);
  assert.match(css, /@page \{ size: A4;/);
});

test('invoice API: plan limits for the line item, seller contact fields, payment method', async () => {
  const app = await makeApp({ CONTACT_EMAIL: 'billing@peerova.test', INVOICE_SELLER_PHONE: '+84 28 0000 0000' });
  const s = await app.signup('inv@peerova.test');
  const o = (await s.u('POST', '/api/v1/orders', { body: { license_id: s.licenseId, plan: 'studio', months: 3, currency: 'VND' } })).data.order;
  let r = await s.u('GET', `/api/v1/orders/${o.code}/invoice`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.item, { srv: 15, ccu: 5000 });
  assert.equal(r.data.seller.email, 'billing@peerova.test'); assert.equal(r.data.seller.phone, '+84 28 0000 0000');
  assert.equal(r.data.order.status, 'pending'); assert.ok(!r.data.order.provider);
  const other = await app.signup('other-inv@peerova.test');
  assert.equal((await other.u('GET', `/api/v1/orders/${o.code}/invoice`)).status, 404);
  const js = readFileSync(new URL('../public/assets/invoice.js', import.meta.url), 'utf8');
  for (const k of ['payos', 'sepay', 'lemonsqueezy', 'manual']) assert.ok(js.includes(`${k}:`), k);
  r = await app.call('GET', `/api/v1/orders/${o.code}/invoice`);
  assert.equal(r.status, 401);
});
