// Cloudflare Pages Function: thin wrapper. All logic lives in src/app.js (portable).
import { connect } from 'cloudflare:sockets';
import { handle, relayAuthorize } from '../../src/app.js';

/** SMTP transport for src/mail.js on Workers: implicit TLS (465) or STARTTLS (587). */
export function connectSmtpCloudflare({ host, port, tls }) {
  const wrap = (socket) => {
    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    return {
      async read() { const { value, done } = await reader.read(); return done ? null : value; },
      write: (bytes) => writer.write(bytes),
      async startTls() {
        reader.releaseLock(); writer.releaseLock();
        return wrap(socket.startTls());
      },
      close: () => socket.close(),
    };
  };
  const secureTransport = tls === 'implicit' ? 'on' : tls === 'starttls' ? 'starttls' : 'off';
  return wrap(connect({ hostname: host, port }, { secureTransport, allowHalfOpen: false }));
}

export const onRequest = async (context) => {
  const { request, env } = context;
  // Last-resort relay: WebSocket upgrade → the room's Durable Object (separate Worker
  // "peerova-relay", so relay load or quota can never take the website down).
  if (new URL(request.url).pathname.startsWith('/api/v1/relay/')) {
    const a = await relayAuthorize(request, env);
    if (a.error) return new Response(JSON.stringify({ error: a.error }), { status: a.status, headers: { 'content-type': 'application/json' } });
    if (!env.RELAY) return new Response(JSON.stringify({ error: 'relay_unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
    const headers = new Headers(request.headers);
    headers.delete('authorization');
    headers.set('x-relay-role', a.role);
    headers.set('x-relay-lane', String(a.lane));
    headers.set('x-relay-tier', a.tier);
    return env.RELAY.get(env.RELAY.idFromName(a.room)).fetch(new Request(request.url, { headers }));
  }
  return handle(request, env, { waitUntil: context.waitUntil.bind(context), connectSmtp: connectSmtpCloudflare });
};
