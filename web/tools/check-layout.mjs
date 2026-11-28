#!/usr/bin/env node
// Layout regression check.
//   node tools/check-layout.mjs            -> static lint (CSS + HTML), always available
//   node tools/check-layout.mjs --browser  -> also renders every page in headless Chrome at
//        360/390/768/1024/1440 px and fails on horizontal overflow, JS exceptions or CSP errors.
//        Needs Node >= 22 (global WebSocket) and google-chrome/chromium on PATH. Screenshots go to
//        tools/.layout-shots/ (git-ignored).
import { readFileSync, readdirSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');
const problems = [];

// ------------------------------------------------------------------ static lint
export function lintCss(css) {
  const out = [];
  // Drop @media blocks that only apply to wide screens (min-width >= 480px): fixed widths are fine there.
  const stripped = css.replace(/@media[^{]*min-width:\s*(\d+)px[^{]*\{([^{}]*\{[^{}]*\})*[^{}]*\}/g, (m, w) => (Number(w) >= 480 ? '' : m));
  const lines = stripped.split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/(?<![-\w])(width|min-width|flex-basis)\s*:\s*(\d+)px/g)) {
      if (Number(m[2]) > 360) out.push(`css: fixed ${m[1]} ${m[2]}px (> 360px) — "${line.trim().slice(0, 90)}"`);
    }
    for (const m of line.matchAll(/minmax\(\s*(\d+)px/g)) {
      if (Number(m[1]) > 160) out.push(`css: grid minmax(${m[1]}px, …) without min(100%, …) can overflow small screens — "${line.trim().slice(0, 90)}"`);
    }
    for (const m of line.matchAll(/grid-template-columns:\s*(\d+)px\s+/g)) {
      out.push(`css: fixed grid column ${m[1]}px outside a min-width media query — "${line.trim().slice(0, 90)}"`);
    }
  });
  return out;
}

export function lintHtml(file, html) {
  const out = [];
  if (/\sstyle="/i.test(html)) out.push(`${file}: inline style attribute (blocked by CSP)`);
  if (/<script(?![^>]*\ssrc=)[^>]*>\s*\S/i.test(html)) out.push(`${file}: inline <script> (blocked by CSP)`);
  if (/\son[a-z]+="/i.test(html)) out.push(`${file}: inline event handler (blocked by CSP)`);
  if (!/<meta name="viewport" content="width=device-width, initial-scale=1">/.test(html)) out.push(`${file}: missing responsive viewport meta`);
  return out;
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

export function staticCheck() {
  const out = [];
  out.push(...lintCss(readFileSync(path.join(PUB, 'assets/style.css'), 'utf8')));
  for (const f of walk(PUB).filter((f) => f.endsWith('.html'))) out.push(...lintHtml(path.relative(ROOT, f), readFileSync(f, 'utf8')));
  return out;
}

// ------------------------------------------------------------------ browser check
// Options (env): LAYOUT_ONLY=admin,/pricing (page substrings), LAYOUT_WIDTHS=390,1440, LAYOUT_PARTS=pages,hero,invoice,admin
const ONLY = String(process.env.LAYOUT_ONLY || '').split(',').filter(Boolean);
const WIDTHS = String(process.env.LAYOUT_WIDTHS || '').split(',').filter(Boolean).map(Number);
const PARTS = String(process.env.LAYOUT_PARTS || 'pages,hero,invoice,admin,live').split(',');
async function browserCheck() {
  if (typeof WebSocket === 'undefined') { console.log('browser check skipped: needs Node >= 22 (global WebSocket)'); return []; }
  let chromeBin = null;
  for (const b of ['google-chrome', 'chromium', 'chromium-browser']) { try { execFileSync('which', [b], { stdio: 'ignore' }); chromeBin = b; break; } catch { /* next */ } }
  if (!chromeBin) { console.log('browser check skipped: no chrome/chromium on PATH'); return []; }

  const { createApp } = await import('../server/node-server.mjs');
  const SEED = 'zHDb5B4ujRWNvhal4CDBz5kWzyN-idlqLYGGmuTb-Og'; // test-vector seed (test only)
  const { server, DB } = await createApp({ env: { LICENSE_SIGNING_KEY: SEED, ADMIN_EMAILS: 'admin@layout.test', COOKIE_SECURE: '0', BANK_ID: 'VCB', BANK_ACCOUNT: '0123456789' }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const J = { 'content-type': 'application/json', 'x-peerova-csrf': '1' };
  const su = await fetch(base + '/api/v1/auth/signup', { method: 'POST', headers: J, body: JSON.stringify({ email: 'admin@layout.test', password: 'layoutpass1', name: 'Layout Admin' }) });
  const sj = await su.json();
  // Verify the email (the emailed token is replaced by one we know) -> grants permanent Dev access, enables admin.
  const C = await import('../src/crypto.js');
  const { FREE_EXPIRES_AT } = await import('../src/plans.js');
  const vtok = 'layout-verify-' + C.randomToken(16);
  await DB.prepare('INSERT INTO email_tokens (id, user_id, email, expires_at, used, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(await C.sha256Hex(vtok), sj.user.id, 'admin@layout.test', Math.floor(Date.now() / 1000) + 3600, Math.floor(Date.now() / 1000)).run();
  const verified = await (await fetch(base + '/api/v1/auth/verify', { method: 'POST', headers: J, body: JSON.stringify({ token: vtok }) })).json();
  const { license } = verified;
  if (!license?.key || license.plan !== 'dev' || license.expires_at !== FREE_EXPIRES_AT || verified.trial !== null) {
    server.close();
    return ['browser: email verification did not grant a permanent free Dev license without a trial'];
  }
  const appId = sj.project.id;
  const cookie = su.headers.getSetCookie()[0].split(';')[0];
  await fetch(base + '/api/v1/lease', { method: 'POST', headers: J, body: JSON.stringify({ key: license.key, mid: 'a1b2c3d4e5f60718', hostname: 'srv-hcm-01' }) });
  const lob = await (await fetch(base + '/api/v1/lobby/upsert', { method: 'POST', headers: J, body: JSON.stringify({ app: appId, ticket: 'pvt_' + 'x'.repeat(60), name: 'Demo web cho khách hàng', public: true, players: 3, max: 16, mode: 'web', region: 'VN', version: '1.2', tags: ['https'] }) })).json();
  // keep the demo lobby alive during the run (TTL 45 s)
  const lobBody = { app: appId, ticket: 'pvt_' + 'x'.repeat(60), name: 'Demo web cho khách hàng', public: true, players: 3, max: 16, mode: 'web', region: 'VN', version: '1.2', tags: ['https'], secret: lob.secret };
  const hb = setInterval(() => { fetch(base + '/api/v1/lobby/upsert', { method: 'POST', headers: J, body: JSON.stringify(lobBody) }).catch(() => {}); }, 10000);
  // Enrol 2FA so the admin pages (and the header "Admin" entry) render for real.
  const { totpAt } = await import('../src/totp.js');
  const st = await (await fetch(base + '/api/v1/me/2fa/setup', { method: 'POST', headers: { ...J, cookie }, body: '{}' })).json();
  await fetch(base + '/api/v1/me/2fa/enable', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ code: await totpAt(st.secret, Math.floor(Date.now() / 1000)) }) });
  const ord = await (await fetch(base + '/api/v1/orders', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify({ license_id: license.license_id || license.id, plan: 'indie', months: 1, currency: 'VND' }) })).json();
  if (ord.free !== true || ord.activated !== true || ord.payment !== null || ord.order?.amount !== 0 || ord.order?.status !== 'paid' || ord.order?.provider !== 'free' || ord.license?.plan !== 'indie' || ord.license?.expires_at !== FREE_EXPIRES_AT) {
    clearInterval(hb); server.close();
    return ['browser: free plan activation did not return a paid zero-value order and permanent license without payment'];
  }

  const port = 9300 + Math.floor(Math.random() * 500);
  const profile = path.join(ROOT, 'tools/.layout-shots/profile');
  mkdirSync(profile, { recursive: true });
  const chrome = spawn(chromeBin, ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let ws;
  for (let i = 0; i < 100 && !ws; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find((t) => t.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch { /* wait */ }
    if (!ws) await sleep(150);
  }
  if (!ws) { chrome.kill(); server.close(); return ['browser: could not connect to Chrome DevTools']; }
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map(); const errors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || '').split('\n')[0]);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/status of 401/.test(m.params.entry.text)) errors.push('log: ' + m.params.entry.text);
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  await send('Network.setCookie', { name: cookie.split('=')[0], value: cookie.split('=')[1], url: base });

  const pages = ['/', '/pricing', '/docs', '/developers', '/developers/unity', '/developers/csharp', '/developers/python', '/download', '/brand', '/connect', `/connect?app=${appId}`, `/connect?code=${lob.code}`, '/login', '/forgot', '/signup', '/legal/terms', '/legal/privacy', '/reset', '/verify',
    '/dashboard#licenses', '/dashboard#rooms', '/dashboard#usage', '/dashboard#orders', '/dashboard#profile',
    '/admin#overview', '/admin#users', '/admin#licenses', '/admin#orders', '/admin#payments', '/admin#plans', '/admin#payment', '/admin#site', '/admin#audit', `/invoice?code=${ord.order.code}`];
  const out = [];
  const shots = path.join(ROOT, 'tools/.layout-shots');
  const pageList = ONLY.length ? pages.filter((p) => ONLY.some((o) => (o.startsWith('=') ? p === o.slice(1) : p.includes(o)))) : pages;
  const THEMES = String(process.env.LAYOUT_THEMES || '').split(',').filter(Boolean); // e.g. light,dark (default: browser default)
  for (const w of (PARTS.includes('pages') ? (WIDTHS.length ? WIDTHS : [360, 390, 768, 1024, 1440]) : [])) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 860, deviceScaleFactor: 1, mobile: w < 768 });
    for (const theme of (THEMES.length ? THEMES : [''])) {
    if (theme) await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: theme }] });
    for (const p of pageList) {
      await send('Page.navigate', { url: 'about:blank' }); // force a full load even when only the #hash differs
      await sleep(50);
      const before = errors.length;
      await send('Page.navigate', { url: base + p });
      await sleep(p === '/' ? 1500 : 900);
      // Report the widest offending element, if any.
      const res = await evalJs(`(() => {
        const iw = document.documentElement.clientWidth; const sw = document.documentElement.scrollWidth;
        let worst = null;
        if (sw > iw) for (const n of document.querySelectorAll('body *')) {
          const r = n.getBoundingClientRect();
          if (r.right > iw + 1 && getComputedStyle(n).position !== 'fixed' && !n.closest('.table-wrap,pre,.seg-nav,.tabs')) { if (!worst || r.right > worst.r) worst = { r: Math.round(r.right), tag: n.tagName.toLowerCase() + (n.className && typeof n.className === 'string' ? '.' + n.className.split(' ').join('.') : '') }; }
        }
        return JSON.stringify({ iw, sw, worst });
      })()`);
      const m = JSON.parse(res || '{}');
      if (m.sw > m.iw) out.push(`browser ${w}px ${p}: horizontal overflow ${m.sw} > ${m.iw}${m.worst ? ' (widest: ' + m.worst.tag + ' → ' + m.worst.r + 'px)' : ''}`);
      for (const e of errors.slice(before)) out.push(`browser ${w}px ${p}: ${e}`);
      if (p.startsWith('/admin')) {
        // admin console: no overlapping text, and on phones every control is a comfortable tap target (≥ 44 px)
        const a = JSON.parse((await evalJs(`(() => {
          const app = document.getElementById('app');
          const hiddenIn = (n) => { const d = n.closest('details:not([open])'); return d && !n.closest('summary'); };
          const vis = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden' && !hiddenIn(n); };
          const leaves = [...app.querySelectorAll('*')].filter((n) => [...n.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim()) && vis(n) && !n.closest('svg, .chart, option'));
          // per-line boxes, so a wrapped inline span does not count as one big rectangle
          const rs = leaves.map((n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].filter((b) => b.width > 1 && b.height > 1); });
          const bad = [];
          outer: for (let i = 0; i < leaves.length; i++) pair: for (let j = i + 1; j < leaves.length; j++) {
            if (leaves[i].contains(leaves[j]) || leaves[j].contains(leaves[i])) continue;
            for (const A of rs[i]) for (const B of rs[j]) {
              const ox = Math.min(A.right, B.right) - Math.max(A.left, B.left), oy = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
              if (ox > 3 && oy > 3) { bad.push(leaves[i].textContent.trim().slice(0, 30) + ' <> ' + leaves[j].textContent.trim().slice(0, 30)); if (bad.length > 4) break outer; continue pair; }
            }
          }
          const small = innerWidth < 768 ? [...app.querySelectorAll('button, a.btn, input:not([type=checkbox]):not([type=radio]), select, summary')]
            .filter((n) => vis(n) && n.getBoundingClientRect().height < 43.5).map((n) => (n.textContent || n.placeholder || n.type || n.tagName).trim().slice(0, 30)).slice(0, 5) : [];
          return JSON.stringify({ bad, small });
        })()`)) || '{}');
        for (const b of a.bad || []) out.push(`browser ${w}px ${p}: overlapping text: ${b}`);
        for (const b of a.small || []) out.push(`browser ${w}px ${p}: tap target < 44px: ${b}`);
      }
      if (p.startsWith('/dashboard') || p.startsWith('/admin')) {
        // Admin entry: visible button on wide screens; inside the mobile menu (opened) on narrow ones, without overflow.
        const a = JSON.parse(await evalJs(`(() => {
          const d = document.getElementById('nav-admin'), mBtn = document.querySelector('.menu-btn');
          const vis = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
          let mobile = null;
          if (!vis(d) && vis(mBtn)) { mBtn.click(); const m = document.getElementById('m-admin'); const r = m && m.getBoundingClientRect();
            mobile = { vis: vis(m), inside: !!r && r.right <= document.documentElement.clientWidth + 1, sw: document.documentElement.scrollWidth, iw: document.documentElement.clientWidth }; mBtn.click(); }
          return JSON.stringify({ desk: vis(d), mobile });
        })()`) || '{}');
        if (!a.desk && !(a.mobile && a.mobile.vis && a.mobile.inside)) out.push(`browser ${w}px ${p}: admin entry not reachable in header/mobile menu`);
        if (a.mobile && a.mobile.sw > a.mobile.iw) out.push(`browser ${w}px ${p}: mobile menu overflows ${a.mobile.sw} > ${a.mobile.iw}`);
      }
      // admin / dashboard pages: full-page shots so every section can be reviewed
      const full = /^\/(admin|dashboard)/.test(p) ? Math.min(5000, Number(await evalJs('document.documentElement.scrollHeight')) || 860) : 0;
      const shot = await send('Page.captureScreenshot', full ? { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: full, scale: 1 } } : { format: 'png' });
      writeFileSync(path.join(shots, `${w}${theme ? '-' + theme : ''}-${p.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home'}.png`), Buffer.from(shot.result.data, 'base64'));
    }
    }
  }
  // Hero canvas captions: no overlapping text boxes, all inside the canvas (exposed via ?debug=1).
  for (const w of (PARTS.includes('hero') ? (WIDTHS.length ? WIDTHS : [360, 768, 1440, 1920]) : [])) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: w < 768 });
    for (const lang of ['vi', 'en']) {
      for (const t of [1300, 2600, 4200, 6200]) { // sample several animation phases
        await send('Page.navigate', { url: 'about:blank' }); await sleep(50);
        await send('Page.navigate', { url: `${base}/?debug=1&lang=${lang}` });
        await sleep(t);
        const res = await evalJs(`(() => { const c = document.getElementById('hero-canvas'); const r = c.getBoundingClientRect();
          const b = window.__heroBoxes || []; const bad = [];
          for (let i = 0; i < b.length; i++) {
            const a = b[i];
            if (a.x < 0 || a.y < 0 || a.x + a.w > r.width + 0.5 || a.y + a.h > r.height + 0.5) bad.push('outside: ' + a.id + ' ' + a.text + ' [' + [a.x, a.y, a.w, a.h].map(Math.round) + ' in ' + Math.round(r.width) + 'x' + Math.round(r.height) + ']');
            for (let j = i + 1; j < b.length; j++) { const o = b[j];
              if (a.x < o.x + o.w && o.x < a.x + a.w && a.y < o.y + o.h && o.y < a.y + a.h) bad.push('overlap: ' + a.text + ' <> ' + o.text); }
          }
          return JSON.stringify({ n: b.length, bad });
        })()`);
        const m = JSON.parse(res || '{"n":0,"bad":["no boxes"]}');
        if (t === 6200) { // keep a picture of the finished scene for review
          const box = JSON.parse(await evalJs(`JSON.stringify((() => { const r = document.querySelector('.hero-canvas-wrap').getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; })())`));
          const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: box.x, y: box.y, width: box.w, height: box.h, scale: 1 } });
          if (shot.result) writeFileSync(path.join(shots, `hero-${w}-${lang}.png`), Buffer.from(shot.result.data, 'base64'));
        }
        if (!m.n) out.push(`hero ${w}px ${lang}: no caption boxes exposed`);
        for (const x of m.bad) out.push(`hero ${w}px ${lang} t=${t}: ${x}`);
      }
    }
  }
  // Live config: limits still update without a rebuild, while all prices stay free and trials stay retired.
  if (PARTS.includes('live')) {
    const post = (body) => fetch(base + '/api/v1/admin/plans', { method: 'POST', headers: { ...J, cookie }, body: JSON.stringify(body) });
    const saved = await post({ plans: { indie: { ccu: 234 }, dev: { ccu: 7 } } });
    if (!saved.ok) out.push(`live: admin plans edit failed (${saved.status})`);
    const paidAttempt = await post({ plans: { indie: { vnd: 1 } } });
    if (paidAttempt.status !== 400) out.push(`live: a nonzero price edit was not rejected (${paidAttempt.status})`);
    const effective = await (await fetch(base + '/api/v1/plans', { cache: 'no-store' })).json();
    if (effective.free !== true || effective.trial_available !== false || Object.hasOwn(effective.plans || {}, 'trial') ||
        !['dev', 'indie', 'pro', 'studio', 'enterprise'].every((key) => effective.plans?.[key]?.vnd === 0 && effective.plans?.[key]?.usd === 0 && effective.plans?.[key]?.days === 0)) {
      out.push('live: public plans did not preserve free prices and retire the trial after a limit edit');
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const [pg, expr, want] of [
      ['/pricing', `document.querySelector('[data-plan-key="indie"]')?.textContent`, '234'],
      ['/pricing', `[...document.querySelectorAll('[data-plan="dev.ccu"]')].map((n) => n.textContent).join(',')`, '7'],
      ['/', `[...document.querySelectorAll('[data-plan="dev.ccu"]')].map((n) => n.textContent).join(',')`, '7'],
      ['/signup', `/miễn phí/i.test(document.querySelector('main')?.textContent || '')`, 'true'],
    ]) {
      await send('Page.navigate', { url: 'about:blank' }); await sleep(50);
      await send('Page.navigate', { url: base + pg + '?lang=vi' }); await sleep(1200);
      const got = String(await evalJs(expr) || '');
      if (!got.includes(want)) out.push(`live: ${pg} does not show the edited value ${want} (got "${got.slice(0, 80)}")`);
      const trialBindings = await evalJs(`document.querySelectorAll('[data-plan^="trial."]').length`);
      if (trialBindings !== 0) out.push(`live: ${pg} still exposes ${trialBindings} retired trial bindings`);
    }
    await post({ reset: true });
  }

  // Invoice: a fixed light document in every site theme, on screen and in print; item text must contrast with its row.
  const contrastJs = `(() => {
    const lum = (c) => { const m = c.match(/[\\d.]+/g).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
    const bgOf = (n) => { for (; n; n = n.parentElement) { const b = getComputedStyle(n).backgroundColor; const a = b.match(/[\\d.]+/g); if (a && (a.length < 4 || Number(a[3]) > 0.5)) return b; } return 'rgb(255,255,255)'; };
    const ratio = (n) => { const a = lum(getComputedStyle(n).color), b = lum(bgOf(n)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    const cells = [...document.querySelectorAll('.inv-item td, .inv-item td *, .invoice th, .invoice .total, .inv-parties p, .inv-status')].filter((n) => n.textContent.trim());
    const worst = cells.reduce((w, n) => { const r = ratio(n); return r < w.r ? { r, t: n.textContent.trim().slice(0, 40) } : w; }, { r: 99, t: '' });
    const inv = document.querySelector('.invoice');
    return JSON.stringify({ n: cells.length, worst, header: !!document.querySelector('.site-header') && getComputedStyle(document.querySelector('.site-header')).display !== 'none',
      clipped: inv ? inv.scrollWidth > inv.clientWidth + 1 : true, bg: inv ? getComputedStyle(inv).backgroundColor : '' });
  })()`;
  await send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 1200, deviceScaleFactor: 1, mobile: false });
  for (const media of (PARTS.includes('invoice') ? ['screen', 'print'] : [])) {
    for (const theme of ['light', 'dark', 'system-dark']) {
      await send('Emulation.setEmulatedMedia', { media, features: [{ name: 'prefers-color-scheme', value: theme === 'light' ? 'light' : 'dark' }] });
      await send('Page.navigate', { url: 'about:blank' }); await sleep(50);
      await send('Page.navigate', { url: `${base}/invoice?code=${ord.order.code}` });
      await sleep(900);
      if (theme !== 'system-dark') await evalJs(`document.documentElement.setAttribute('data-theme', '${theme}')`);
      await sleep(100);
      const m = JSON.parse((await evalJs(contrastJs)) || '{}');
      const tag = `invoice ${media} ${theme}`;
      if (!m.n) out.push(`${tag}: invoice did not render`);
      else if (m.worst.r < 4.5) out.push(`${tag}: low contrast ${m.worst.r.toFixed(2)} on "${m.worst.t}"`);
      if (m.bg !== 'rgb(255, 255, 255)') out.push(`${tag}: invoice background ${m.bg}, expected white`);
      if (m.clipped) out.push(`${tag}: invoice content clipped horizontally`);
      if (media === 'print' && m.header) out.push(`${tag}: site header visible in print`);
      if (media === 'print' && theme === 'dark') {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path.join(shots, 'invoice-print-dark.png'), Buffer.from(shot.result.data, 'base64'));
      }
    }
  }
  await send('Emulation.setEmulatedMedia', { media: '', features: [] });

  clearInterval(hb); ws.close(); chrome.kill(); server.close();
  console.log(`browser: completed ${PARTS.join(',')} checks; screenshots in tools/.layout-shots/`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  problems.push(...staticCheck());
  if (process.argv.includes('--browser')) problems.push(...(await browserCheck()));
  if (problems.length) { console.log(problems.map((p) => '✗ ' + p).join('\n')); process.exit(1); }
  console.log('✓ layout check passed');
  process.exit(0);
}
