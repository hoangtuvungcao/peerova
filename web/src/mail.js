// Minimal SMTP client (RFC 5321) + MIME message builder (RFC 5322 / 2045-2047). No dependencies.
// Transport is injected so this file is runtime-agnostic:
//   connectSmtp({ host, port, tls: 'implicit' | 'starttls' | 'none' }) -> SmtpSocket
//   SmtpSocket = { read(): Promise<Uint8Array|null>, write(Uint8Array): Promise<void>,
//                  startTls(): Promise<SmtpSocket>, close(): Promise<void> }
// Adapters: server/smtp-node.mjs (node:tls / node:net), functions/api/[[path]].js (cloudflare:sockets).

const enc = new TextEncoder();
const dec = new TextDecoder();

export class SmtpError extends Error {
  constructor(message, code = 0) { super(message); this.name = 'SmtpError'; this.code = code; }
}

export function mailConfig(env) {
  const port = parseInt(env.SMTP_PORT || '465', 10);
  const tls = env.SMTP_TLS === '0' ? 'none' : port === 465 ? 'implicit' : 'starttls';
  return {
    host: env.SMTP_HOST || '', port, tls, user: env.SMTP_USER || '', pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || env.SMTP_USER || '', replyTo: env.MAIL_REPLY_TO || '', timeoutMs: parseInt(env.SMTP_TIMEOUT_MS || '15000', 10),
  };
}
export const mailConfigured = (env) => { const c = mailConfig(env); return !!(c.host && c.user && c.pass && c.from); };

// ------------------------------------------------------------------ encoding helpers
const b64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
export const b64utf8 = (str) => b64(enc.encode(str));

/** RFC 2047 encoded-word (B) for non-ASCII header text, split so each word stays ≤ 75 chars. */
export function encodeHeaderWord(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words = [];
  let chunk = '';
  for (const ch of text) { // never split a UTF-8 sequence
    if (enc.encode(chunk + ch).length > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${b64utf8(w)}?=`).join('\r\n ');
}

/** Quoted-printable (RFC 2045) of UTF-8 text with CRLF line breaks and ≤ 76-char lines. */
export function quotedPrintable(text) {
  const lines = String(text).replace(/\r\n|\r|\n/g, '\n').split('\n');
  return lines.map((line) => {
    const bytes = enc.encode(line);
    let out = '', cur = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const last = i === bytes.length - 1;
      let t;
      if ((b === 9 || b === 32) && last) t = '=' + b.toString(16).toUpperCase().padStart(2, '0');
      else if (b === 61 || b < 32 && b !== 9 || b > 126) t = '=' + b.toString(16).toUpperCase().padStart(2, '0');
      else t = String.fromCharCode(b);
      if (cur.length + t.length > 75) { out += cur + '=\r\n'; cur = ''; }
      cur += t;
    }
    return out + cur;
  }).join('\r\n');
}

/** SMTP transparency (RFC 5321 §4.5.2): lines starting with "." get an extra ".". */
export const dotStuff = (data) => data.replace(/(^|\r\n)\./g, '$1..');

export function parseAddress(s) {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/.exec(String(s || ''));
  if (m) return { name: (m[1] || '').trim(), addr: m[2] };
  const a = String(s || '').trim();
  return { name: '', addr: a };
}
const validAddr = (a) => /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]+$/.test(a) && a.length <= 254;
const formatAddress = ({ name, addr }) => (name ? `${encodeHeaderWord(name.replace(/["\r\n]/g, ''))} <${addr}>` : addr);

function rfc5322Date(d = new Date()) {
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p = (n) => String(n).padStart(2, '0');
  return `${day}, ${p(d.getUTCDate())} ${mon} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

/** Builds the full RFC 5322 message (CRLF line endings) — multipart/alternative text + HTML. */
export function buildMessage({ from, to, subject, text, html, replyTo, date = new Date(), messageId }) {
  const f = parseAddress(from), t = parseAddress(to);
  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  const domain = (f.addr.split('@')[1] || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '');
  const boundary = `=_peerova_${rnd}`;
  const headers = [
    `Date: ${rfc5322Date(date)}`,
    `Message-ID: ${messageId || `<${rnd}.${Date.now()}@${domain}>`}`,
    `From: ${formatAddress(f)}`,
    `To: ${formatAddress(t)}`,
    ...(replyTo ? [`Reply-To: ${formatAddress(parseAddress(replyTo))}`] : []),
    `Subject: ${encodeHeaderWord(String(subject || '').replace(/[\r\n]+/g, ' '))}`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type, body) => [`--${boundary}`, `Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: quoted-printable', '', quotedPrintable(body)].join('\r\n');
  return headers.join('\r\n') + '\r\n\r\n' + 'This is a multi-part message in MIME format.\r\n' +
    part('text/plain', text || '') + '\r\n' + part('text/html', html || `<pre>${String(text || '')}</pre>`) + `\r\n--${boundary}--\r\n`;
}

// ------------------------------------------------------------------ SMTP conversation
class Conn {
  constructor(sock, timeoutMs, mask) { this.sock = sock; this.buf = ''; this.timeoutMs = timeoutMs; this.mask = mask; }
  async readReply() {
    const lines = [];
    for (;;) {
      let i;
      while ((i = this.buf.indexOf('\n')) < 0) {
        let timer;
        const chunk = await Promise.race([
          this.sock.read(),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new SmtpError('SMTP timeout', 0)), this.timeoutMs); }),
        ]).finally(() => clearTimeout(timer));
        if (chunk === null || chunk === undefined) throw new SmtpError('SMTP connection closed', 0);
        this.buf += dec.decode(chunk, { stream: true });
        if (this.buf.length > 65536) throw new SmtpError('SMTP reply too long', 0);
      }
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      const m = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!m) throw new SmtpError('Malformed SMTP reply', 0);
      lines.push(m[3]);
      if (m[2] === ' ') return { code: Number(m[1]), lines, text: lines.join(' ') };
    }
  }
  async cmd(line, expect, label) {
    if (line !== null) await this.sock.write(enc.encode(line + '\r\n'));
    const r = await this.readReply();
    const ok = Array.isArray(expect) ? expect.includes(r.code) : r.code === expect;
    if (!ok) throw new SmtpError(`${label || (line || 'greeting').split(' ')[0]} failed: ${r.code} ${this.mask(r.text)}`, r.code);
    return r;
  }
}

function caps(reply) {
  const c = { auth: [], starttls: false };
  for (const l of reply.lines.slice(1)) {
    const u = l.toUpperCase();
    if (u.startsWith('AUTH')) c.auth = u.replace(/^AUTH[ =]/, '').split(/\s+/).filter(Boolean);
    if (u === 'STARTTLS') c.starttls = true;
  }
  return c;
}

/**
 * Sends one message. Returns { code, response } of the final DATA reply.
 * cfg from mailConfig(env); connect = injected socket factory.
 */
export async function sendMail(cfg, connect, { to, subject, text, html, replyTo }) {
  if (!connect) throw new SmtpError('No SMTP transport available in this runtime', 0);
  if (!cfg.host || !cfg.user || !cfg.pass || !cfg.from) throw new SmtpError('SMTP not configured', 0);
  const from = parseAddress(cfg.from), rcpt = parseAddress(to);
  if (!validAddr(from.addr) || !validAddr(rcpt.addr)) throw new SmtpError('Invalid address', 0);
  const secretForms = [cfg.pass, b64utf8(cfg.pass), b64utf8(`\0${cfg.user}\0${cfg.pass}`)].filter(Boolean);
  const mask = (s) => secretForms.reduce((acc, x) => acc.split(x).join('***'), String(s));
  let sock = await connect({ host: cfg.host, port: cfg.port, tls: cfg.tls });
  let c = new Conn(sock, cfg.timeoutMs, mask);
  try {
    await c.cmd(null, 220, 'greeting');
    const ehloName = (from.addr.split('@')[1] || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';
    let ehlo = await c.cmd(`EHLO ${ehloName}`, 250);
    let cp = caps(ehlo);
    if (cfg.tls === 'starttls') {
      if (!cp.starttls) throw new SmtpError('Server does not offer STARTTLS', 0);
      await c.cmd('STARTTLS', 220);
      sock = await sock.startTls();
      c = new Conn(sock, cfg.timeoutMs, mask);
      ehlo = await c.cmd(`EHLO ${ehloName}`, 250);
      cp = caps(ehlo);
    }
    // AUTH LOGIN (fallback AUTH PLAIN)
    const tryLogin = async () => {
      const r = await c.cmd('AUTH LOGIN', [334, 504, 502, 535], 'AUTH');
      if (r.code !== 334) return r;
      await c.cmd(b64utf8(cfg.user), 334, 'AUTH user');
      return c.cmd(b64utf8(cfg.pass), [235, 535, 534, 454], 'AUTH');
    };
    const tryPlain = () => c.cmd(`AUTH PLAIN ${b64utf8(`\0${cfg.user}\0${cfg.pass}`)}`, [235, 535, 534, 454, 504], 'AUTH');
    let auth;
    if (cp.auth.length && !cp.auth.includes('LOGIN') && cp.auth.includes('PLAIN')) auth = await tryPlain();
    else {
      auth = await tryLogin();
      if (auth.code === 504 || auth.code === 502) auth = await tryPlain();
    }
    if (auth.code !== 235) throw new SmtpError(`AUTH failed: ${auth.code} ${mask(auth.text)}`, auth.code);

    await c.cmd(`MAIL FROM:<${from.addr}>`, 250);
    await c.cmd(`RCPT TO:<${rcpt.addr}>`, [250, 251]);
    await c.cmd('DATA', 354);
    const msg = buildMessage({ from: cfg.from, to: rcpt.name ? to : rcpt.addr, subject, text, html, replyTo: replyTo || cfg.replyTo });
    await sock.write(enc.encode(dotStuff(msg).replace(/\r\n$/, '') + '\r\n.\r\n'));
    const done = await c.readReply();
    if (done.code !== 250) throw new SmtpError(`DATA failed: ${done.code} ${mask(done.text)}`, done.code);
    try { await c.cmd('QUIT', [221, 250]); } catch { /* ignore */ }
    return { code: done.code, response: mask(done.text) };
  } catch (e) {
    if (e instanceof SmtpError) { e.message = mask(e.message); throw e; }
    throw new SmtpError(mask(e && e.message || String(e)), 0);
  } finally {
    try { await sock.close(); } catch { /* ignore */ }
  }
}
