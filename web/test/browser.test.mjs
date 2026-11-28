// Real-browser checks (headless Chrome). Skipped automatically when Chrome or a global WebSocket
// (Node >= 22) is not available, so the default suite stays offline and portable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/node-server.mjs';
import { VECTOR } from './helpers.mjs';

function chromeBin() {
  for (const b of ['google-chrome', 'chromium', 'chromium-browser']) { try { execFileSync('which', [b], { stdio: 'ignore' }); return b; } catch { /* next */ } }
  return null;
}
const BIN = typeof WebSocket === 'undefined' ? null : chromeBin();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withBrowser(fn) {
  const { server } = await createApp({ env: { LICENSE_SIGNING_KEY: VECTOR.seed_b64url, COOKIE_SECURE: '0' }, dbFile: ':memory:' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = mkdtempSync(path.join(tmpdir(), 'pv-chrome-'));
  const chrome = spawn(BIN, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 100 && !ws; i++) {
    try { const file = path.join(profile, 'DevToolsActivePort'); const port = existsSync(file) && Number(readFileSync(file, 'utf8').split('\n')[0]); if (port) { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find((t) => t.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } } catch { /* wait */ }
    if (!ws) await sleep(150);
  }
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  const open = async (url, width, wait = 1200) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    await send('Page.navigate', { url: 'about:blank' }); await sleep(50);
    await send('Page.navigate', { url: base + url }); await sleep(wait);
  };
  try { await send('Network.setCacheDisabled', { cacheDisabled: true }); await fn({ open, evalJs }); }
  finally {
    const exited = chrome.exitCode === null ? new Promise((resolve) => chrome.once('exit', resolve)) : Promise.resolve();
    let exitTimer;
    if (chrome.exitCode === null) {
      // Let Chrome stop its profile-writing children before removing the profile.
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: ++id, method: 'Browser.close' }));
      else chrome.kill();
      await Promise.race([exited, new Promise((resolve) => { exitTimer = setTimeout(resolve, 5000); })]);
      clearTimeout(exitTimer);
      if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
    }
    ws.close();
    pending.clear();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    // Chromium may finish flushing a child profile after its parent exits.
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('pricing: no empty feature rows in any language', { skip: !BIN && 'needs Chrome + Node >= 22' }, async () => {
  await withBrowser(async ({ open, evalJs }) => {
    for (const lang of ['vi', 'en']) {
      await open(`/pricing?lang=${lang}`, 1280);
      const r = JSON.parse(await evalJs(`JSON.stringify({ n: document.querySelectorAll('#plans li').length,
        empty: Array.from(document.querySelectorAll('#plans li')).filter((li) => !li.innerText.replace(/→/g, '').trim()).length })`));
      assert.ok(r.n >= 20, `feature rows rendered (${lang})`);
      assert.equal(r.empty, 0, `empty feature rows in ${lang}`);
    }
  });
});

test('hero canvas: caption boxes never overlap and stay inside the canvas', { skip: !BIN && 'needs Chrome + Node >= 22' }, async () => {
  await withBrowser(async ({ open, evalJs }) => {
    for (const w of [360, 768, 1440, 1920]) {
      for (const lang of ['vi', 'en']) {
        for (const t of [900, 4300]) {
          await open(`/?debug=1&lang=${lang}`, w, t);
          const r = JSON.parse(await evalJs(`(() => { const c = document.getElementById('hero-canvas').getBoundingClientRect(); const b = window.__heroBoxes || []; const bad = [];
            for (let i = 0; i < b.length; i++) { const a = b[i];
              if (a.x < 0 || a.y < 0 || a.x + a.w > c.width + .5 || a.y + a.h > c.height + .5) bad.push('outside ' + a.text);
              for (let j = i + 1; j < b.length; j++) { const o = b[j]; if (a.x < o.x + o.w && o.x < a.x + a.w && a.y < o.y + o.h && o.y < a.y + a.h) bad.push(a.text + ' <> ' + o.text); } }
            return JSON.stringify({ n: b.length, bad, texts: b.map((x) => x.text).join(' | ') }); })()`));
          assert.ok(r.n >= 5, `captions exposed at ${w}px`);
          assert.deepEqual(r.bad, [], `${w}px ${lang} t=${t}`);
          assert.ok(!/supernode/i.test(r.texts), 'no supernode in the hero');
        }
      }
    }
  });
});
