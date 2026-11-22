// Last-resort relay (CONTRACT §12): authorization + Node relay end-to-end over raw WebSockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { relayAuthorize } from '../src/app.js';
import { RELAY_LIMITS } from '../src/relay-limits.js';
import { createApp } from '../server/node-server.mjs';
import { makeApp, VECTOR, verifyOverHttp } from './helpers.mjs';

const ROOM = 'a'.repeat(32);
const req = (path, headers = {}) => new Request('https://x.test' + path, { headers: { upgrade: 'websocket', ...headers } });

test('relayAuthorize: path/role/lane validation, 426 without upgrade, lease on role s ⇒ licensed', async () => {
  const app = await makeApp();
  const env = app.env;
  assert.deepEqual(await relayAuthorize(req('/api/v1/relay/xyz?role=s'), env), { status: 404, error: 'not_found' });
  assert.deepEqual(await relayAuthorize(req(`/api/v1/relay/${'A'.repeat(32)}?role=s`), env), { status: 404, error: 'not_found' }, 'room must be lowercase hex');
  assert.deepEqual(await relayAuthorize(new Request(`https://x.test/api/v1/relay/${ROOM}?role=s`), env), { status: 426, error: 'websocket_required' });
  for (const q of ['role=x', '', 'role=s&lane=4', 'role=c&lane=-1', 'role=s&lane=1.5', 'role=s&lane=abc']) {
    assert.deepEqual(await relayAuthorize(req(`/api/v1/relay/${ROOM}?${q}`), env), { status: 400, error: 'bad_request' }, q);
  }
  assert.deepEqual(await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=c&lane=3`), env), { room: ROOM, role: 'c', lane: 3, tier: 'dev' });
  assert.equal((await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=s`), env)).tier, 'dev');
  assert.equal((await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=s`, { authorization: 'Lease garbage' }), env)).tier, 'dev');
  const s = await app.signup('relay@peerova.test');
  const lease = (await app.call('POST', '/api/v1/lease', { body: { key: s.key, mid: 'abcdef0123456789' } })).data.lease;
  assert.equal((await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=s&lane=0`, { authorization: `Lease ${lease}` }), env)).tier, 'licensed');
  assert.equal((await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=c`, { authorization: `Lease ${lease}` }), env)).tier, 'dev', 'only the server side can raise the tier');
  await app.DB.prepare("UPDATE licenses SET status = 'revoked'").run();
  assert.equal((await relayAuthorize(req(`/api/v1/relay/${ROOM}?role=s`, { authorization: `Lease ${lease}` }), env)).tier, 'dev');
});

// ---- minimal WebSocket client (masked frames, binary only)
function wsConnect(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    const key = randomBytes(16).toString('base64');
    let buf = Buffer.alloc(0), open = false;
    const messages = [];
    let closed = false, closeInfo = null;
    const waiters = [];
    const wake = () => { while (waiters.length) waiters.shift()(); };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!open) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        const head = buf.subarray(0, i).toString();
        buf = buf.subarray(i + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { sock.destroy(); return reject(new Error(head.split('\r\n')[0])); }
        open = true; resolve(api);
      }
      for (;;) {
        if (buf.length < 2) break;
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (buf.length < off + len) break;
        const op = buf[0] & 15, p = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (op === 2) messages.push(Buffer.from(p));
        if (op === 8) closeInfo = p.length >= 2 ? p.readUInt16BE(0) : 0;
      }
      wake();
    });
    sock.on('close', () => { closed = true; wake(); });
    sock.on('error', (e) => { if (!open) reject(e); });
    const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`);
    const api = {
      send(payload) {
        const mask = randomBytes(4), n = payload.length;
        const head = n < 126 ? Buffer.from([0x82, 0x80 | n]) : n <= 0xffff ? Buffer.from([0x82, 0x80 | 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x82; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
        const body = Buffer.from(payload); for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
        sock.write(Buffer.concat([head, mask, body]));
      },
      async next(ms = 2000) {
        const until = Date.now() + ms;
        while (!messages.length && !closed && Date.now() < until) await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
        return messages.shift() || null;
      },
      async waitClosed(ms = 3000) { const until = Date.now() + ms; while (!closed && Date.now() < until) await new Promise((r) => { waiters.push(r); setTimeout(r, 50); }); return closed; },
      get closed() { return closed; }, get closeCode() { return closeInfo; },
      close() { sock.destroy(); },
    };
  });
}

// "len u16 BE | packet" framing used inside each binary message (CONTRACT §12)
const pkt = (...packets) => Buffer.concat(packets.map((p) => { const b = Buffer.from(p); const h = Buffer.alloc(2); h.writeUInt16BE(b.length); return Buffer.concat([h, b]); }));

test('node relay: pairs s/c, forwards binary both ways, drops unpaired, rejects oversize, closes dev rooms past the byte quota', async () => {
  const saved = { ...RELAY_LIMITS.dev };
  const { server } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, COOKIE_SECURE: '0' }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    // non-websocket / bad requests are refused at the HTTP level
    await assert.rejects(wsConnect(port, `/api/v1/relay/${ROOM}?role=x`), /400/);
    await assert.rejects(wsConnect(port, '/api/v1/relay/short?role=s'), /404/);

    const room = randomBytes(16).toString('hex');
    const s = await wsConnect(port, `/api/v1/relay/${room}?role=s&lane=0`);
    s.send(pkt('early')); // no partner yet: dropped silently
    const c = await wsConnect(port, `/api/v1/relay/${room}?role=c&lane=0`);
    assert.equal(await c.next(300), null, 'unpaired message was dropped');
    c.send(pkt('hello server', 'second'));
    assert.deepEqual(await s.next(), pkt('hello server', 'second'), 'c → s, framing preserved');
    const big = randomBytes(40000);
    s.send(pkt(big));
    assert.deepEqual(await c.next(), pkt(big), 's → c (16-bit length frame)');

    // oversize message (> maxMessage) closes the sender
    const room2 = randomBytes(16).toString('hex');
    const s2 = await wsConnect(port, `/api/v1/relay/${room2}?role=s`);
    const c2 = await wsConnect(port, `/api/v1/relay/${room2}?role=c`);
    c2.send(Buffer.alloc(RELAY_LIMITS.maxMessage + 1));
    assert.equal(await c2.waitClosed(), true, 'oversize sender disconnected');
    assert.equal(await s2.waitClosed(), true, 'room torn down when one side is gone');

    // dev byte quota
    RELAY_LIMITS.dev.maxBytes = 10_000;
    const room3 = randomBytes(16).toString('hex');
    const s3 = await wsConnect(port, `/api/v1/relay/${room3}?role=s`);
    const c3 = await wsConnect(port, `/api/v1/relay/${room3}?role=c`);
    for (let i = 0; i < 3; i++) { c3.send(Buffer.alloc(3000, 1)); assert.ok(await s3.next()); }
    c3.send(Buffer.alloc(3000, 2)); // crosses 10 000 bytes
    assert.equal(await c3.waitClosed(), true);
    assert.equal(await s3.waitClosed(), true, 'dev room closed past maxBytes');

    s.close(); c.close();
  } finally {
    Object.assign(RELAY_LIMITS.dev, saved);
    server.close();
  }
});

test('node relay: licensed room (lease on role s) is not subject to the dev byte quota', async () => {
  const saved = { ...RELAY_LIMITS.dev };
  const { server, DB } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, COOKIE_SECURE: '0' }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port, base = `http://127.0.0.1:${port}`;
  try {
    const su0 = await (await fetch(base + '/api/v1/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-peerova-csrf': '1' }, body: JSON.stringify({ email: 'lic@peerova.test', password: 'licensepass1' }) })).json();
    const su = { ...su0, trial: await verifyOverHttp(DB, base, 'lic@peerova.test') };
    const lease = (await (await fetch(base + '/api/v1/lease', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: su.trial.key, mid: 'abcdef0123456789' }) })).json()).lease;
    RELAY_LIMITS.dev.maxBytes = 1000;
    const room = randomBytes(16).toString('hex');
    const s = await wsConnect(port, `/api/v1/relay/${room}?role=s&lane=1`, { authorization: `Lease ${lease}` });
    const c = await wsConnect(port, `/api/v1/relay/${room}?role=c&lane=1`);
    for (let i = 0; i < 5; i++) { c.send(Buffer.alloc(900, i)); assert.equal((await s.next()).length, 900); }
    assert.equal(c.closed, false);
    s.close(); c.close();
  } finally {
    Object.assign(RELAY_LIMITS.dev, saved);
    server.close();
  }
});
