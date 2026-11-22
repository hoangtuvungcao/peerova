// Peerova last-resort relay for the Node/VPS deployment (no dependencies).
// Same protocol and limits as the Cloudflare Durable Object (web/relay/relay.js):
//   GET /api/v1/relay/<room>?role=s|c&lane=N  (WebSocket upgrade)
// Pairs the server (s) and client (c) of a room lane by lane and forwards opaque,
// end-to-end encrypted Peerova packets. Rooms live in memory.
import { createHash } from 'node:crypto';
import { relayAuthorize } from '../src/app.js';
import { RELAY_LIMITS as L } from '../src/relay-limits.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x82, n]) : n <= 0xffff ? Buffer.from([0x82, 126, n >> 8, n & 255]) : null;
  if (head) return Buffer.concat([head, payload]);
  const h = Buffer.alloc(10); h[0] = 0x82; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2);
  return Buffer.concat([h, payload]);
}

export function createRelayHub(env) {
  const rooms = new Map(); // room -> { s: Map(lane, sock), c: Map(lane, sock), tier, bytes, started, timer }

  function closeRoom(id) {
    const r = rooms.get(id);
    if (!r) return;
    rooms.delete(id);
    clearInterval(r.timer);
    for (const side of [r.s, r.c]) for (const sock of side.values()) sock.destroy();
  }

  async function onUpgrade(req, socket, head, ip) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    headers.set('cf-connecting-ip', ip);
    const url = new URL(req.url || '/', 'http://relay.local');
    const a = await relayAuthorize({ url: url.href, headers }, env);
    const key = req.headers['sec-websocket-key'];
    if (a.error || !key) {
      socket.end(`HTTP/1.1 ${a.status || 400} ${a.error || 'bad_request'}\r\nConnection: close\r\n\r\n`);
      return;
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    let r = rooms.get(a.room);
    if (!r) {
      r = { s: new Map(), c: new Map(), tier: 'dev', bytes: 0, started: Date.now() };
      r.timer = setInterval(() => {
        const age = Date.now() - r.started;
        if ((!r.s.size || (!r.c.size && !r.mux)) && age > L.pairWaitSecs * 1000) return closeRoom(a.room);
        if (age > (r.tier === 'licensed' ? L.licensed.maxSecs : L.dev.maxSecs) * 1000) closeRoom(a.room);
      }, 5000);
      r.timer.unref(); // never keep the process alive just for a relay room
      rooms.set(a.room, r);
    }
    if (a.role === 's') r.tier = a.tier;
    // Standby ("mux") rooms: one per server, many clients, each with a random 8-byte cid
    // (same protocol as the Durable Object).
    const cid = a.role === 'c' ? (url.searchParams.get('cid') || '') : '';
    const mux = a.role === 's' && url.searchParams.get('mux') === '1';
    if (cid && !/^[0-9a-f]{16}$/.test(cid)) return socket.destroy();
    if (mux) r.mux = true;
    const slot = cid ? `${cid}:${a.lane}` : a.lane;
    const cidBytes = cid ? Buffer.from(cid, 'hex') : null;
    const mine = a.role === 's' ? r.s : r.c, theirs = a.role === 's' ? r.c : r.s;
    mine.get(slot)?.destroy();
    mine.set(slot, socket);
    let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15, masked = buf[1] & 128;
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        if (len > L.maxMessage || !masked) return socket.destroy();
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const p = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
        buf = buf.subarray(off + 4 + len);
        if (op === 8) return socket.destroy();
        if (op === 9) { if (p.length <= 125) socket.write(Buffer.concat([Buffer.from([0x8a, p.length]), p])); continue; }
        if (op !== 2) continue;
        let peer, out = p;
        if (mux) {
          if (p.length < 9) continue;
          const id = p.subarray(0, 8).toString('hex');
          peer = r.c.get(`${id}:${a.lane}`) || [...r.c].find(([k]) => k.startsWith(id + ':'))?.[1];
          out = p.subarray(8);
        } else if (cidBytes) {
          peer = r.s.get(a.lane) || r.s.values().next().value;
          out = Buffer.concat([cidBytes, p]);
        } else {
          peer = theirs.get(a.lane) || theirs.values().next().value;
        }
        if (!peer || peer.destroyed) continue; // partner not here yet: drop (the engine retransmits)
        r.bytes += out.length; // count forwarded bytes only (same as the Durable Object)
        if (r.tier !== 'licensed' && r.bytes > L.dev.maxBytes) return closeRoom(a.room);
        peer.write(frame(out));
      }
    });
    const gone = () => {
      if (mine.get(slot) === socket) mine.delete(slot);
      if (cid) return; // a standby-room client leaving never closes the room
      if (!mine.size) closeRoom(a.room);
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  const closeAll = () => { for (const id of [...rooms.keys()]) closeRoom(id); };
  return { onUpgrade, rooms, closeAll };
}
