// Starts the real Node adapter (server/node-server.mjs) on a free port and smoke-tests pages + API over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/node-server.mjs';
import { VECTOR, verifyOverHttp } from './helpers.mjs';

test('node adapter serves pages with CSP, pretty URLs, 404, and routes /api/*', async () => {
  const { server, DB } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, ADMIN_EMAILS: 'admin@peerova.test', COOKIE_SECURE: '0' }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of ['/', '/pricing', '/docs', '/login', '/signup', '/dashboard', '/admin', '/download', '/brand', '/invoice', '/reset', '/verify', '/rooms', '/play', '/connect', '/forgot', '/legal/terms', '/legal/privacy']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get('content-type'), /text\/html/, p);
      const csp = r.headers.get('content-security-policy');
      assert.ok(csp && csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'"), p);
      const html = await r.text();
      assert.ok(!/<script>(?!<\/script>)/.test(html) && !/ style="/.test(html) && !/onclick=/i.test(html), `no inline script/style in ${p}`);
    }
    assert.equal((await fetch(base + '/nope')).status, 404);
    const red = await fetch(base + '/pricing.html', { redirect: 'manual' });
    assert.equal(red.status, 308);
    assert.equal((await fetch(base + '/register', { redirect: 'manual' })).headers.get('location'), '/signup');
    assert.equal((await fetch(base + '/_headers')).status, 404);
    assert.equal((await fetch(base + '/../schema.sql')).status, 404);
    for (const a of ['/robots.txt', '/.well-known/security.txt'].concat([])) assert.equal((await fetch(base + a)).status, 200, a);
    assert.equal((await fetch(base + '/.dev.vars')).status, 404);
    for (const a of ['/assets/style.css', '/favicon.ico', '/brand/logo-mark.svg', '/brand/og.png', '/site.webmanifest']) assert.equal((await fetch(base + a)).status, 200, a);

    const pk = await (await fetch(base + '/api/v1/pubkey')).json();
    assert.equal(pk.key, VECTOR.public_key_b64url);
    const su = await fetch(base + '/api/v1/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-peerova-csrf': '1' }, body: JSON.stringify({ email: 'http@game.vn', password: 'longenough1' }) });
    assert.equal(su.status, 201);
    const cookie = su.headers.getSetCookie()[0].split(';')[0];
    await su.json();
    const trial = await verifyOverHttp(DB, base, 'http@game.vn');
    const lease = await fetch(base + '/api/v1/lease', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: trial.key, mid: 'abcdef0123456789' }) });
    assert.equal(lease.status, 200);
    assert.equal((await fetch(base + '/api/v1/dashboard', { headers: { cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/v1/dashboard')).status, 401);
  } finally {
    server.close();
  }
});
