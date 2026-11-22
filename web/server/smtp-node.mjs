// Node transport for src/mail.js: implicit TLS (465), STARTTLS (587) or plain TCP (tests only).
import net from 'node:net';
import tls from 'node:tls';

function wrap(socket, host) {
  const chunks = [];
  let waiter = null, ended = false, error = null;
  const onData = (d) => { chunks.push(new Uint8Array(d)); if (waiter) { const w = waiter; waiter = null; w(); } };
  const onEnd = () => { ended = true; if (waiter) { const w = waiter; waiter = null; w(); } };
  const onError = (e) => { error = e; onEnd(); };
  socket.on('data', onData); socket.on('end', onEnd); socket.on('close', onEnd); socket.on('error', onError);
  const detach = () => { socket.off('data', onData); socket.off('end', onEnd); socket.off('close', onEnd); socket.off('error', onError); };
  return {
    async read() {
      while (!chunks.length) {
        if (error) throw error;
        if (ended) return null;
        await new Promise((r) => { waiter = r; });
      }
      return chunks.shift();
    },
    write: (bytes) => new Promise((res, rej) => socket.write(bytes, (e) => (e ? rej(e) : res()))),
    async startTls() {
      detach();
      const secure = tls.connect({ socket, servername: host });
      await new Promise((res, rej) => { secure.once('secureConnect', res); secure.once('error', rej); });
      return wrap(secure, host);
    },
    close: async () => { detach(); socket.end(); socket.destroy(); },
  };
}

export function connectSmtpNode({ host, port, tls: mode }) {
  return new Promise((resolve, reject) => {
    const s = mode === 'implicit'
      ? tls.connect({ host, port, servername: host }, () => resolve(wrap(s, host)))
      : net.connect({ host, port }, () => resolve(wrap(s, host)));
    s.setTimeout(30000, () => s.destroy(new Error('SMTP socket timeout')));
    s.once('error', reject);
  });
}
