// Peerova last-resort relay — Cloudflare Durable Object (one object per room).
// Deploy: cd web/relay && npx wrangler deploy
// The Pages site binds it as RELAY (script_name "peerova-relay") and forwards
// authorized WebSocket upgrades here with x-relay-role / x-relay-lane / x-relay-tier.
//
// It only forwards opaque, end-to-end encrypted Peerova packets between the server
// (role s) and the client (role c) on the same lane. Uses the WebSocket Hibernation
// API so idle rooms cost nothing. Limits: see RELAY_LIMITS in src/app.js.
import { RELAY_LIMITS as L } from '../src/relay-limits.js';

export class RelayRoom {
  constructor(state) {
    this.state = state;
    this.bytes = null; // loaded lazily: memory is reset when the object hibernates
    this.flushed = 0;
  }

  async fetch(request) {
    const role = request.headers.get('x-relay-role');
    const lane = request.headers.get('x-relay-lane') || '0';
    const tier = request.headers.get('x-relay-tier') || 'dev';
    if (!['s', 'c'].includes(role)) return new Response('bad request', { status: 400 });
    // Standby ("mux") rooms: one per server, shared by all its clients. Each client has a
    // random cid; server→client messages start with the 8-byte cid, client→server
    // messages get it prepended here. No per-connection handshake with the server needed.
    const q = new URL(request.url).searchParams;
    const cid = role === 'c' ? (q.get('cid') || '') : '';
    const mux = role === 's' && q.get('mux') === '1';
    if (cid && !/^[0-9a-f]{16}$/.test(cid)) return new Response('bad request', { status: 400 });
    const tag = cid ? `k${cid}${lane}` : `${role}${lane}`;
    for (const old of this.state.getWebSockets(tag)) try { old.close(1000, 'replaced'); } catch { /* gone */ }
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server, cid ? [tag, role, `k${cid}`] : [tag, role]);
    server.serializeAttachment({ role, lane, tier, cid, mux });
    if (mux) await this.state.storage.put('mux', true);
    const started = (await this.state.storage.get('started')) || Date.now();
    await this.state.storage.put('started', started);
    if (role === 's') await this.state.storage.put('tier', tier);
    await this.state.storage.setAlarm(Date.now() + L.pairWaitSecs * 1000);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    if (typeof msg === 'string') return;
    if (msg.byteLength > L.maxMessage) return ws.close(1009, 'too big');
    const { role, lane, cid, mux } = ws.deserializeAttachment();
    let peer;
    if (mux) {
      if (msg.byteLength < 9) return;
      const id = [...new Uint8Array(msg, 0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
      peer = this.state.getWebSockets(`k${id}${lane}`)[0] || this.state.getWebSockets(`k${id}`)[0];
      msg = msg.slice(8);
    } else if (cid) {
      peer = this.state.getWebSockets(`s${lane}`)[0] || this.state.getWebSockets('s')[0];
      const out = new Uint8Array(8 + msg.byteLength);
      out.set(cid.match(/../g).map((h) => parseInt(h, 16)));
      out.set(new Uint8Array(msg), 8);
      msg = out.buffer;
    } else {
      peer = this.state.getWebSockets(`${role === 's' ? 'c' : 's'}${lane}`)[0]
        || this.state.getWebSockets(role === 's' ? 'c' : 's')[0]; // lane missing: any lane of the peer
    }
    if (!peer) return; // partner not here yet: drop (the engine retransmits)
    if (this.bytes === null) {
      // Restore the byte counter after hibernation so dev quota cannot be reset by idling.
      return this.state.storage.get('bytes').then((b) => { this.bytes = this.flushed = Number(b) || 0; this.webSocketMessage(ws, msg); });
    }
    this.bytes += msg.byteLength;
    if (this.bytes - this.flushed > 1024 * 1024) { this.flushed = this.bytes; this.state.storage.put('bytes', this.bytes); }
    if (this.bytes > L.dev.maxBytes && this.tier !== 'licensed') {
      // Re-read the tier lazily (hibernation may have reset memory).
      return this.state.storage.get('tier').then((t) => {
        this.tier = t;
        if (t !== 'licensed') this.closeAll(4002, 'dev relay quota');
        else peer.send(msg);
      });
    }
    peer.send(msg);
  }

  webSocketClose(ws) {
    const { role, cid } = ws.deserializeAttachment() || {};
    if (cid) return; // a standby-room client leaving never affects the server or others
    // When one side is fully gone, close the other so both engines notice quickly.
    if (role && this.state.getWebSockets(role).filter((w) => w !== ws).length === 0) {
      for (const w of this.state.getWebSockets(role === 's' ? 'c' : 's')) try { w.close(1000, 'peer left'); } catch { /* gone */ }
    }
    // Nobody left: forget the room so a later session on the same id starts fresh.
    if (this.state.getWebSockets().filter((w) => w !== ws).length === 0) {
      this.bytes = null;
      return this.state.storage.deleteAll();
    }
  }

  webSocketError(ws) { this.webSocketClose(ws); }

  async alarm() {
    const s = this.state.getWebSockets('s').length, c = this.state.getWebSockets('c').length;
    const mux = await this.state.storage.get('mux');
    if (!s || (!c && !mux)) return this.closeAll(4001, 'no partner'); // standby rooms wait for clients
    const tier = (await this.state.storage.get('tier')) || 'dev';
    const started = (await this.state.storage.get('started')) || Date.now();
    const max = (tier === 'licensed' ? L.licensed.maxSecs : L.dev.maxSecs) * 1000;
    if (Date.now() - started > max) return this.closeAll(4003, 'relay time limit');
    await this.state.storage.setAlarm(Date.now() + 60_000);
  }

  async closeAll(code, reason) {
    for (const w of this.state.getWebSockets()) try { w.close(code, reason); } catch { /* gone */ }
    this.bytes = null;
    await this.state.storage.deleteAll();
  }
}

// Direct access (no website in front, e.g. when the site is hosted elsewhere): same
// endpoint; rooms opened this way always get the "dev" limits.
const ROOM = /^\/api\/v1\/relay\/([0-9a-f]{32})\/?$/;
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const m = ROOM.exec(url.pathname);
    if (!m || (request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return new Response('not found', { status: 404 });
    const role = url.searchParams.get('role');
    const lane = Number(url.searchParams.get('lane') || 0);
    if (!['s', 'c'].includes(role) || !Number.isInteger(lane) || lane < 0 || lane > 3) return new Response('bad request', { status: 400 });
    const headers = new Headers(request.headers);
    headers.set('x-relay-role', role);
    headers.set('x-relay-lane', String(lane));
    headers.set('x-relay-tier', 'dev');
    return env.RELAY.get(env.RELAY.idFromName(m[1])).fetch(new Request(request.url, { headers }));
  },
};
