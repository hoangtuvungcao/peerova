// In-process fake SMTP server for tests (plain TCP; the client uses SMTP_TLS=0). No network access.
import net from 'node:net';

export async function startFakeSmtp({ user = 'owner@example.test', pass = 'app-password-test', authMethods = ['LOGIN', 'PLAIN'] } = {}) {
  const messages = [];
  const transcript = [];
  const server = net.createServer((sock) => {
    let buf = '', state = 'cmd', authUser = null, mail = null, data = '', authed = false;
    const send = (l) => { transcript.push('S: ' + l); sock.write(l + '\r\n'); };
    send('220 fake.smtp ESMTP ready');
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      for (;;) {
        if (state === 'data') {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data = buf.slice(0, end + 2);
          buf = buf.slice(end + 5);
          const raw = data.replace(/(^|\r\n)\.\./g, '$1.'); // undo dot-stuffing
          messages.push({ ...mail, raw, stuffed: data });
          state = 'cmd';
          send('250 2.0.0 OK queued');
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        transcript.push('C: ' + line);
        if (state === 'auth-user') { authUser = Buffer.from(line, 'base64').toString(); state = 'auth-pass'; send('334 UGFzc3dvcmQ6'); continue; }
        if (state === 'auth-pass') {
          const p = Buffer.from(line, 'base64').toString();
          state = 'cmd';
          if (authUser === user && p === pass) { authed = true; send('235 2.7.0 Accepted'); } else send('535 5.7.8 Username and Password not accepted');
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) { send('250-fake.smtp'); send('250-AUTH ' + authMethods.join(' ')); send('250-8BITMIME'); send('250 SIZE 35882577'); }
        else if (up === 'AUTH LOGIN') { if (!authMethods.includes('LOGIN')) send('504 5.5.4 Unrecognized authentication type'); else { state = 'auth-user'; send('334 VXNlcm5hbWU6'); } }
        else if (up.startsWith('AUTH PLAIN ')) {
          const [, u, p] = Buffer.from(line.slice(11), 'base64').toString().split('\0');
          if (u === user && p === pass) { authed = true; send('235 2.7.0 Accepted'); } else send('535 5.7.8 Bad credentials');
        } else if (up.startsWith('MAIL FROM:')) { if (!authed) send('530 5.7.0 Authentication required'); else { mail = { from: line.slice(10).replace(/[<>]/g, ''), to: [] }; send('250 OK'); } }
        else if (up.startsWith('RCPT TO:')) { mail.to.push(line.slice(8).replace(/[<>]/g, '')); send('250 OK'); }
        else if (up === 'DATA') { state = 'data'; send('354 Go ahead'); }
        else if (up === 'QUIT') { send('221 bye'); sock.end(); }
        else send('502 5.5.2 Command not recognized');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port, messages, transcript,
    env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_TLS: '0', SMTP_USER: user, SMTP_PASS: pass, MAIL_FROM: `Peerova Hệ thống <${user}>` },
    close: () => new Promise((r) => server.close(r)),
  };
}

/** Minimal MIME helpers for assertions. */
export function decodeHeader(v) {
  return v.replace(/\r\n /g, ' ').replace(/\?=\s+=\?/g, '?==?').replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
}
export function header(raw, name) {
  const head = raw.split('\r\n\r\n')[0].replace(/\r\n[ \t]/g, ' ');
  const m = new RegExp(`^${name}: (.*)$`, 'mi').exec(head);
  return m ? m[1] : null;
}
export function qpDecode(s) {
  const bytes = [];
  const t = s.replace(/=\r\n/g, '');
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-F]{2}$/.test(t.slice(i + 1, i + 3))) { bytes.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...Buffer.from(t[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}
export function parts(raw) {
  const b = /boundary="([^"]+)"/.exec(raw)[1];
  return raw.split('--' + b).slice(1, -1).map((p) => {
    const [h, ...rest] = p.replace(/^\r\n/, '').split('\r\n\r\n');
    return { type: /Content-Type: ([^;\r\n]+)/.exec(h)[1], body: qpDecode(rest.join('\r\n\r\n').replace(/\r\n$/, '')) };
  });
}
