// CONTRACT §10: no public information disclosure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { handle } from '../src/app.js';
import { makeApp, mid, VECTOR, ROOT } from './helpers.mjs';
import { scanPublic, DEV_ALLOW } from '../tools/check-disclosure.mjs';

async function paid(app, email) {
  const s = await app.signup(email);
  await app.DB.prepare("UPDATE licenses SET plan = 'indie', srv = 3 WHERE id = ?").bind(s.licenseId).run();
  return s;
}

test('health is {"ok":true} only; unknown routes and wrong methods look the same', async () => {
  const app = await makeApp();
  const h = await app.call('GET', '/api/v1/health');
  assert.deepEqual(h.data, { ok: true });
  const a = await app.call('GET', '/api/v1/nope');
  const b = await app.call('DELETE', '/api/v1/health');
  assert.equal(a.status, 404); assert.deepEqual(a.data, b.data); assert.equal(b.status, 404);
  for (const k of ['strict-transport-security', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'cross-origin-opener-policy', 'x-robots-tag']) assert.ok(h.headers.get(k), k);
  assert.equal(h.headers.get('x-powered-by'), null);
});

test('internal errors and missing config are generic', async () => {
  const r = await handle(new Request('https://x.test/api/v1/health'), {});
  assert.equal(r.status, 500); assert.deepEqual(await r.json(), { error: 'internal' });
  const app = await makeApp({ LICENSE_SIGNING_KEY: '' });
  const p = await app.call('GET', '/api/v1/pubkey');
  assert.deepEqual(p.data, { error: 'unavailable' });
  const noPay = await makeApp({ PAYOS_CHECKSUM_KEY: '', SEPAY_API_KEY: '', LEMONSQUEEZY_WEBHOOK_SECRET: '' });
  for (const w of ['payos', 'sepay', 'lemonsqueezy']) assert.equal((await noPay.call('POST', `/api/v1/pay/${w}/webhook`, { body: {} })).status, 404, w);
  // a thrown DB error never leaks its message
  const broken = await makeApp();
  broken.env.DB = { prepare() { throw new Error('SQLITE_ERROR: no such table secret_table at /srv/app'); } };
  const e = await broken.call('GET', '/api/v1/stats/public');
  assert.equal(e.status, 500); assert.deepEqual(e.data, { error: 'internal' });
});

test('supernodes require a valid paid lease (401 generic otherwise) and are rate limited per license', async () => {
  const app = await makeApp({ RL_LEASE_KEY: '100' });
  const a = await paid(app, 'sn@peerova.test');
  const t = await app.signup('trial@peerova.test');
  const good = (await app.call('POST', '/api/v1/lease', { body: { key: a.key, mid: mid(1), supernode: '203.0.113.9:47000' } })).data.lease;
  const trial = (await app.call('POST', '/api/v1/lease', { body: { key: t.key, mid: mid(2) } })).data.lease;
  const get = (auth) => app.call('GET', '/api/v1/supernodes', { headers: auth ? { authorization: auth } : {} });
  for (const auth of [null, 'Bearer x', 'Lease ', 'Lease garbage', `Lease ${trial}`, `Lease ${VECTOR.lease}`, `Lease ${good.slice(0, -4)}AAAA`]) {
    const r = await get(auth);
    assert.equal(r.status, 401, String(auth).slice(0, 20)); assert.deepEqual(r.data, { error: 'unauthorized' });
  }
  let r = await get(`Lease ${good}`);
  assert.equal(r.status, 200); assert.deepEqual(r.data.supernodes, ['203.0.113.9:47000']);
  await app.DB.prepare("UPDATE licenses SET status = 'revoked' WHERE id = ?").bind(a.licenseId).run();
  assert.equal((await get(`Lease ${good}`)).status, 401, 'revoked license');
  await app.DB.prepare("UPDATE licenses SET status = 'active', expires_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000) - 5, a.licenseId).run();
  assert.equal((await get(`Lease ${good}`)).status, 401, 'expired license');
  await app.DB.prepare("UPDATE licenses SET expires_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000) + 86400, a.licenseId).run();
  let last;
  for (let i = 0; i < 31; i++) last = await get(`Lease ${good}`);
  assert.equal(last.status, 429);
});

test('public stats: {} below the sample threshold, then only coarse rounded aggregates', async () => {
  const app = await makeApp({ STATS_MIN_SAMPLE: '50', RL_TELEMETRY: '1000' });
  const s = await app.signup('stats@peerova.test');
  const l = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: mid(3) } })).data.lease;
  assert.deepEqual((await app.call('GET', '/api/v1/stats/public')).data, {});
  await app.call('POST', '/api/v1/telemetry', { body: { lease: l, ccu: 5, connects: { ipv6: 1234, mapped: 10, punched: 1, lan: 0 }, failures: 37 } });
  const r = await app.call('GET', '/api/v1/stats/public');
  assert.deepEqual(Object.keys(r.data).sort(), ['connections_30d', 'success_rate']);
  assert.equal(r.data.connections_30d, 1200);
  assert.equal(r.data.success_rate, 0.97);
});

test('plans/downloads expose no config or version hints', async () => {
  const app = await makeApp({ PEEROVA_VERSION: '9.9.9' });
  const p = await app.call('GET', '/api/v1/plans');
  assert.ok(!('payments' in p.data));
  const d = await app.call('GET', '/api/v1/downloads');
  assert.ok(!('version' in d.data));
  assert.ok(Array.isArray(d.data.items) && d.data.items.length >= 3);
  for (const item of d.data.items) {
    assert.ok(item.url && item.url.endsWith('/downloads/' + item.file), item.file);
    assert.ok(!/9\.9\.9|0\.2\.0/.test(item.file), item.file);
  }
});

test('public files pass the disclosure deny-list; headers + robots + security.txt', () => {
  assert.deepEqual(scanPublic(), []);
  const pub = path.join(ROOT, 'public');
  for (const f of ['index.html', 'pricing.html', 'connect.html']) assert.ok(!/supernode/i.test(readFileSync(path.join(pub, f), 'utf8')), f);
  const banned = [/docs\//i, /\.md\b/i, /pvl1/i, /\bspk\b/i, /chống crack/i, /anti-crack/i, /CONTRACT/];
  const walk = (d) => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
  for (const f of walk(pub).filter((x) => x.endsWith('.html'))) {
    let t = readFileSync(f, 'utf8');
    // developer docs: SDK file names like README.md / PROTOCOL.md are allowed (same rule as the scanner)
    if (/^developers(?:\.html$|\/)/.test(path.relative(pub, f))) for (const re of DEV_ALLOW) t = t.replace(re, '');
    for (const re of banned) assert.ok(!re.test(t), `${re} in ${path.relative(pub, f)}`);
    const sn = (t.match(/supernode/gi) || []).length;
    assert.ok(sn === 0 || (f.endsWith('docs.html') && sn <= 2), `supernode in ${path.relative(pub, f)}`);
  }
  const headers = readFileSync(path.join(pub, '_headers'), 'utf8');
  for (const h of ['Strict-Transport-Security: max-age=31536000; includeSubDomains', 'Referrer-Policy: strict-origin-when-cross-origin', 'camera=()', 'microphone=()', 'geolocation=()',
    'X-Content-Type-Options: nosniff', "frame-ancestors 'none'", 'X-Frame-Options: DENY', 'Cross-Origin-Opener-Policy: same-origin', 'X-Robots-Tag: noindex']) assert.ok(headers.includes(h), h);
  const robots = readFileSync(path.join(pub, 'robots.txt'), 'utf8');
  for (const p of ['/dashboard', '/admin', '/invoice', '/reset', '/forgot', '/api/']) assert.ok(robots.includes(`Disallow: ${p}`), p);
  const sec = readFileSync(path.join(pub, '.well-known/security.txt'), 'utf8');
  assert.match(sec, /^Contact: mailto:trong20843@gmail\.com$/m);
  assert.match(sec, /^Expires: \d{4}-\d{2}-\d{2}T/m);
});

test('disclosure deny-list allows customer game-server flags but keeps blocking internal flags', async () => {
  const { DENY } = await import('../tools/check-disclosure.mjs');
  const hits = (t) => DENY.filter(([, re]) => { re.lastIndex = 0; return re.test(t); }).map(([l]) => l);
  for (const ok of ['peerova server --expose udp:7777 --hide-ip', 'peerova server --banned banned.txt', 'peerova server --vpn --vpn-allow tcp:8888,udp:8888', '--expose udp:27015-27030', '"hide_ip": true', 'peerova server --workers 4'])
    assert.deepEqual(hits(ok), [], ok);
  for (const bad of ['peerova server --rdv x', 'peerova server --no-tcp', 'peerova server --relay x', 'peerova lease-info', 'Cloudflare Workers'])
    assert.ok(hits(bad).length > 0, bad);
});
