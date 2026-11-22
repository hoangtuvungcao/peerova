#!/usr/bin/env node
// Node >= 20 adapter: serves public/ statically (honouring _headers / _redirects like Cloudflare Pages)
// and routes /api/* to src/app.js handle(request, env). Proves the app can move to any VPS.
//
//   node --env-file=.env server/node-server.mjs            # PORT=8788 by default
//   PEEROVA_DB_FILE=./data/peerova.db  -> persistent SQLite (Node >= 22.5, node:sqlite)
//   PEEROVA_DB=memory               -> force in-memory engine (data lost on restart)
//   TRUST_PROXY=1 (or N hops)    -> client IP = right-most X-Forwarded-For hop / X-Real-IP (behind nginx/caddy)
//   SITE_URL=https://example.com -> public base URL used for every link in emails (never the Host header)
import { createRelayHub } from './relay-node.mjs';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handle, runScheduled } from '../src/app.js';
import { connectSmtpNode } from './smtp-node.mjs';
import { openDatabase } from './d1-shim.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Parses a wrangler-style .dev.vars file (KEY=VALUE lines, optional quotes, # comments). Values are never logged. */
export function parseDevVars(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
export function loadDevVars(file = path.join(ROOT, '.dev.vars')) {
  if (!existsSync(file)) return {};
  try { return parseDevVars(readFileSync(file, 'utf8')); } catch { return {}; }
}
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.xml': 'application/xml',
};

function globToRe(p) {
  return new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/:\w+/g, '[^/]+') + '$');
}

function parseHeadersFile(file) {
  const rules = [];
  if (!existsSync(file)) return rules;
  let cur = null;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { re: globToRe(line.trim()), headers: [] }; rules.push(cur); continue; }
    const i = line.indexOf(':');
    if (cur && i > 0) cur.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
  }
  return rules;
}

function parseRedirects(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => { const [from, to, code] = l.split(/\s+/); return { re: globToRe(from), to, code: parseInt(code || '302', 10) }; });
}

/**
 * Client IP behind `hops` trusted reverse proxies: the right-most X-Forwarded-For entry is the address our own
 * proxy saw; entries further left are written by the client and are never trusted. Falls back to X-Real-IP
 * (set by the proxy) and then the socket address.
 */
export function proxiedIp(headers, socketIp, hops = 1) {
  const xff = String(headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
  const valid = (x) => /^[0-9a-fA-F:.]{2,45}$/.test(x);
  if (xff.length >= hops) { const cand = xff[xff.length - hops]; if (valid(cand)) return cand; }
  const real = String(headers['x-real-ip'] || '').trim();
  if (real && valid(real)) return real;
  return socketIp;
}

async function findFile(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0')) return null;
  const candidates = p.endsWith('/') ? [p + 'index.html'] : [p, p + '.html', p + '/index.html'];
  for (const c of candidates) {
    const full = path.normalize(path.join(PUBLIC, c));
    if (!full.startsWith(PUBLIC + path.sep) && full !== PUBLIC) continue;
    const base = path.basename(full);
    if (base === '_headers' || base === '_redirects') continue;
    // never serve dotfiles/dot-directories except /.well-known/
    if (path.relative(PUBLIC, full).split(path.sep).some((seg) => seg.startsWith('.') && seg !== '.well-known')) continue;
    try { const s = await stat(full); if (s.isFile()) return full; } catch { /* next */ }
  }
  return null;
}

export async function createApp({ env = process.env, dbFile = env.PEEROVA_DB_FILE || ':memory:', connectSmtp = connectSmtpNode, scheduler = false } = {}) {
  if (dbFile !== ':memory:') mkdirSync(path.dirname(path.resolve(dbFile)), { recursive: true });
  const DB = await openDatabase({ file: dbFile, schemaPath: path.join(ROOT, 'schema.sql') });
  // Links in emails (password reset, email verification, payment return) are built from SITE_URL only — never from
  // the request Host header, which any client can set on a plain Node deployment.
  const siteUrl = /^https?:\/\/[^\s/]+/i.test(String(env.SITE_URL || '')) ? String(env.SITE_URL) : `http://localhost:${env.PORT || 8788}`;
  if (!env.SITE_URL) console.warn(`peerova: SITE_URL not set — email links will use ${siteUrl}`);
  const appEnv = { ...env, DB, SITE_URL: siteUrl };
  const headerRules = parseHeadersFile(path.join(PUBLIC, '_headers'));
  const redirects = parseRedirects(path.join(PUBLIC, '_redirects'));
  // TRUST_PROXY=1 (one reverse proxy) or N (N trusted proxy hops in front of the app).
  const trustHops = /^[1-9]$/.test(String(env.TRUST_PROXY || '')) ? Number(env.TRUST_PROXY) : 0;
  const trustProxy = trustHops > 0;

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || 'localhost';
      const proto = trustProxy && req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0] : 'http';
      const url = new URL(req.url || '/', `${proto}://${host}`);

      if (url.pathname.startsWith('/api/')) {
        const chunks = [];
        let size = 0;
        for await (const ch of req) { size += ch.length; if (size > 1024 * 1024) { res.writeHead(413).end(); return; } chunks.push(ch); }
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        let ip = req.socket.remoteAddress || '0.0.0.0';
        // Observed client IP (CONTRACT §8): socket peer address; X-Forwarded-For only when TRUST_PROXY=1.
        // Any client-supplied CF-Connecting-IP is always overwritten.
        if (trustProxy) ip = proxiedIp(req.headers, ip, trustHops);
        headers.set('cf-connecting-ip', ip.replace(/^::ffff:/, ''));
        const method = req.method || 'GET';
        const request = new Request(url, { method, headers, body: ['GET', 'HEAD'].includes(method) ? undefined : Buffer.concat(chunks) });
        const resp = await handle(request, appEnv, { waitUntil: (p) => Promise.resolve(p).catch(() => {}), connectSmtp });
        const out = {};
        resp.headers.forEach((v, k) => { if (k !== 'set-cookie') out[k] = v; });
        const cookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
        if (cookies.length) out['set-cookie'] = cookies;
        res.writeHead(resp.status, out);
        res.end(method === 'HEAD' ? undefined : Buffer.from(await resp.arrayBuffer()));
        return;
      }

      for (const r of redirects) if (r.re.test(url.pathname)) { res.writeHead(r.code, { location: r.to }).end(); return; }

      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      // Cloudflare-style pretty URLs: /pricing.html -> /pricing
      if (url.pathname.endsWith('.html')) {
        const pretty = url.pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
        res.writeHead(308, { location: pretty + url.search }).end();
        return;
      }
      let file = await findFile(url.pathname);
      let status = 200;
      if (!file) { file = path.join(PUBLIC, '404.html'); status = 404; }
      const body = await readFile(file);
      const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': body.length };
      for (const rule of headerRules) if (rule.re.test(url.pathname)) for (const [k, v] of rule.headers) headers[k.toLowerCase()] = v;
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  // Last-resort relay (same protocol as the Cloudflare Durable Object).
  const relay = createRelayHub(appEnv);
  server.on('upgrade', (req, socket, head) => {
    let ip = req.socket.remoteAddress || '0.0.0.0';
    if (trustProxy) ip = proxiedIp(req.headers, ip, trustHops);
    relay.onUpgrade(req, socket, head, ip.replace(/^::ffff:/, '')).catch(() => socket.destroy());
  });
  server.on('close', () => relay.closeAll());
  let timer = null;
  if (scheduler) {
    const run = () => runScheduled(appEnv, { connectSmtp }).then((sent) => { if (sent.length) console.log(`[peerova] reminders sent: ${sent.length}`); }).catch((e) => console.error('[peerova] scheduler error:', e && e.message));
    setTimeout(run, 60_000).unref();
    timer = setInterval(run, 60 * 60_000);
    timer.unref();
    server.on('close', () => clearInterval(timer));
  }
  return { server, env: appEnv, DB, relay };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // .dev.vars (wrangler format) is loaded if present; real environment variables override it.
  const env = { ...loadDevVars(), ...process.env };
  const port = parseInt(env.PORT || '8788', 10);
  const hostname = env.HOST || '127.0.0.1';
  const { server, DB } = await createApp({ env, dbFile: env.PEEROVA_DB_FILE || ':memory:', scheduler: env.REMINDERS !== '0' });
  if (!env.SMTP_HOST) console.warn('[peerova] SMTP not configured — emails disabled (admin reset links still work).');
  if (!env.LICENSE_SIGNING_KEY) console.warn('[peerova] WARNING: LICENSE_SIGNING_KEY not set — /api/v1/lease will return 503. Run: node tools/keygen.mjs');
  server.listen(port, hostname, () => console.log(`[peerova] web on http://${hostname}:${port}  (db: ${DB.kind}, mail: ${env.SMTP_HOST ? 'smtp' : 'off'})`));
}
