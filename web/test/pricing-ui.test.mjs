// Offline browser regressions: the real UI talks only to synthetic loopback APIs.
// Node 22 supplies native WebSocket/CDP; a fresh Chrome profile isolates every test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const findChrome = () => {
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try { execFileSync('which', [bin], { stdio: 'ignore' }); return bin; } catch { /* next */ }
  }
  return null;
};
const CHROME = typeof WebSocket === 'function' ? findChrome() : null;
const OPTIONS = { skip: !CHROME && 'needs Chrome + Node >= 22', timeout: 90000 };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(predicate, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try { const value = await predicate(); if (value) return value; } catch (e) { lastError = e; }
    await pause(25); // Poll an observable condition, never assume a rendering delay.
  }
  throw new Error('Timed out waiting for ' + label + (lastError ? ': ' + lastError.message : ''));
}

function configuration() {
  return {
    plans: {
      dev: { srv: 1, ccu: 3, vnd: 0, usd: 0, buyable: false },
      trial: { srv: 2, ccu: 75, days: 21, vnd: 0, usd: 0, buyable: false },
      indie: { srv: 3, ccu: 250, vnd: 73000, usd: 3.75, buyable: true },
      pro: { srv: 7, ccu: 1500, vnd: 187000, usd: 7.25, buyable: true },
      studio: { srv: 20, ccu: 6000, vnd: 517000, usd: 20.5, buyable: true },
      enterprise: { srv: 100, ccu: 15000, vnd: 1999000, usd: 89.5, buyable: false },
    },
    contact: 'synthetic-sales@peerova.test',
  };
}

function fixtureServer() {
  const user = { id: 'ui-user', email: 'synthetic-admin@peerova.test', is_admin: true, twofa: true, email_verified: true };
  const state = {
    config: configuration(), failPlans: false, failAdminPlans: false,
    planRequests: 0, adminPlanRequests: 0, adminPosts: [], orderPosts: [],
  };
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'GET' && url.pathname === '/api/v1/plans') {
        state.planRequests++;
        return state.failPlans ? reply(503, { error: 'internal' }) : reply(200, state.config);
      }
      if (req.method === 'GET' && ['/api/v1/session', '/api/v1/me'].includes(url.pathname)) return reply(200, { user });
      if (req.method === 'GET' && url.pathname === '/api/v1/dashboard') {
        return reply(200, { user, orders: [], notifications: [], projects: [{
          id: 'ui-project', name: 'Synthetic game server', app_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          licenses: [{ id: 'ui-license', plan: 'trial', key_hint: 'TEST0', status: 'active', expires_at: Math.floor(Date.now() / 1000) + 86400 * 20, active_servers: 0, srv: 2, ccu: 75 }],
        }] });
      }
      if (req.method === 'GET' && url.pathname === '/api/v1/admin/plans') {
        state.adminPlanRequests++;
        return state.failAdminPlans ? reply(503, { error: 'internal' }) : reply(200, { plans: state.config.plans, updated_at: 0 });
      }
      if (req.method === 'POST' && ['/api/v1/admin/plans', '/api/v1/orders'].includes(url.pathname)) {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        let payload;
        try { payload = JSON.parse(raw); } catch { return reply(400, { error: 'bad_setting' }); }
        if (url.pathname === '/api/v1/orders') {
          state.orderPosts.push(payload);
          return reply(400, { error: 'bad_setting' });
        }
        state.adminPosts.push(payload);
        for (const [key, values] of Object.entries(payload.plans || {})) Object.assign(state.config.plans[key], values);
        return reply(200, { ok: true, plans: state.config.plans, updated_at: 1 });
      }
      return reply(404, { error: 'not_found' });
    }
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '') + (path.extname(pathname) ? '' : '.html');
    const file = path.resolve(PUBLIC, relative);
    if (!file.startsWith(PUBLIC) || !existsSync(file)) { res.writeHead(404).end(); return; }
    try {
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(readFileSync(file));
    } catch { res.writeHead(404).end(); }
  });
  return { server, state };
}

async function withBrowser(run) {
  const { server, state } = fixtureServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const profile = mkdtempSync(path.join(tmpdir(), 'peerova-pricing-ui-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  let ws;
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  try {
    const port = await until(() => {
      if (chrome.exitCode !== null) throw new Error('Chrome exited: ' + chrome.exitCode);
      const file = path.join(profile, 'DevToolsActivePort');
      return existsSync(file) && Number(readFileSync(file, 'utf8').split('\n')[0]);
    }, 'Chrome debugging port');
    const target = await until(async () => {
      const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      return targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    }, 'Chrome page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    const waitFor = (expression, label) => until(() => evaluate(expression), label || expression);
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: [
      'window.__pricingUiRequests = [];',
      'const originalFetch = window.fetch;',
      'window.fetch = function(input, options = {}) {',
      '  const url = new URL(typeof input === "string" ? input : input.url, location.href);',
      '  if (url.origin !== location.origin) throw new Error("UI test blocked a non-local API");',
      '  const entry = { method: options.method || "GET", path: url.pathname, body: options.body || null, settled: false };',
      '  window.__pricingUiRequests.push(entry);',
      '  return originalFetch.apply(this, arguments).then(response => { entry.settled = true; return response; }, error => { entry.settled = true; throw error; });',
      '};',
    ].join('\n') });
    const browser = {
      state, evaluate, waitFor,
      async open(route, width = 1440) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
        const result = await send('Page.navigate', { url: base + route });
        assert.ok(!result.errorText, result.errorText);
        const pathname = new URL(route, base).pathname;
        await waitFor('location.pathname === ' + JSON.stringify(pathname) + ' && document.readyState === "complete"', 'page load ' + route);
      },
      async settle() { await evaluate('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))'); },
      async click(selector) {
        assert.equal(await evaluate('(() => { const n = document.querySelector(' + JSON.stringify(selector) + '); if (!n) return false; n.click(); return true; })()'), true, 'click target ' + selector);
      },
      async button(text, root = 'document') {
        const expression = '(() => { const buttons = Array.from((' + root + ').querySelectorAll("button")); const b = buttons.find(n => n.offsetParent !== null && ' + JSON.stringify(text) + '.test(n.innerText)); if (!b) return false; b.click(); return true; })()';
        // Regular expressions are supplied as source strings so only visible localized text is used.
        const source = expression.replace(JSON.stringify(text) + '.test', '(' + text + ').test');
        assert.equal(await evaluate(source), true, 'visible button ' + text);
      },
      async field(selector, value) {
        await evaluate('(() => { const n = document.querySelector(' + JSON.stringify(selector) + '); if (!n) throw new Error("Missing input"); n.value = ' + JSON.stringify(value) + '; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); })()');
      },
      async screenshot(name) {
        const directory = process.env.PEEROVA_UI_SCREENSHOT_DIR;
        if (!directory) return;
        mkdirSync(directory, { recursive: true });
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        writeFileSync(path.join(directory, name + '.png'), Buffer.from(shot.data, 'base64'));
      },
    };
    await run(browser);
    assert.deepEqual(exceptions, [], 'no unhandled browser exceptions');
  } finally {
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    let exitTimer;
    if (chrome.exitCode === null) {
      // A graceful close lets Chrome flush and stop its profile-writing children.
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' }));
      else chrome.kill();
      await Promise.race([exited, new Promise((resolve) => { exitTimer = setTimeout(resolve, 5000); })]);
      clearTimeout(exitTimer);
      if (chrome.exitCode === null) { chrome.kill('SIGKILL'); await exited; }
    }
    if (ws) ws.close();
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Browser closed')); }
    pending.clear();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const cardPrice = (key) => 'document.querySelector(' + JSON.stringify('[data-plan-key="' + key + '"] .price') + ')?.innerText';
const priceReady = 'document.querySelectorAll("#plans [data-plan-key]").length === 6';
const noInvalidText = (browser, root) => browser.evaluate('!/(?:NaN|undefined|null)/.test(document.querySelector(' + JSON.stringify(root) + ').innerText)');
const checkoutState = '(() => { const b = document.querySelector(".modal .btn-primary"); return b && { disabled: b.disabled, text: b.innerText }; })()';

test('pricing UI uses live amounts, selected-currency trial and yearly totals; focus fetches fresh prices', OPTIONS, async () => {
  await withBrowser(async (b) => {
    await b.open('/pricing?lang=vi');
    await b.waitFor(priceReady, 'six priced plan cards');
    assert.deepEqual(await b.evaluate('Array.from(document.querySelectorAll("#plans [data-plan-key]")).map(n => n.dataset.planKey).slice(0, 3)'), ['indie', 'pro', 'studio']);
    assert.match(await b.evaluate(cardPrice('indie')), /73\.000\s*₫/);
    assert.match(await b.evaluate(cardPrice('trial')), /^0\s*₫$/);
    await b.click('[data-cur="USD"]');
    await b.click('[data-period="12"]');
    assert.match(await b.evaluate(cardPrice('indie')), /\$37\.50/);
    assert.match(await b.evaluate(cardPrice('indie')), /năm/);
    assert.equal(await b.evaluate(cardPrice('trial')), '$0', 'trial follows selected currency');
    assert.equal(await noInvalidText(b, '#main'), true, 'prices and loading/status text have no serialization markers');
    const requests = b.state.planRequests;
    b.state.config.plans.indie.usd = 4.25;
    await b.evaluate('window.dispatchEvent(new Event("focus"))');
    await b.waitFor(cardPrice('indie') + '?.includes("$42.50")', 'fresh annual amount after focus');
    assert.ok(b.state.planRequests > requests, 'focus performs a new API request');
    assert.equal(await noInvalidText(b, '#main'), true);
  });
});

test('pricing UI has no fabricated prices when the API fails and Retry makes a fresh request', OPTIONS, async () => {
  await withBrowser(async (b) => {
    b.state.failPlans = true;
    await b.open('/pricing?lang=en');
    await b.waitFor('document.querySelector("#pricing-state button")?.innerText.includes("Retry")', 'inline pricing Retry');
    assert.equal(await b.evaluate('document.querySelectorAll("#plans a[href*=upgrade]").length'), 0);
    assert.equal(await b.evaluate('document.querySelectorAll("#plans [data-plan-key]").length'), 0, 'no fallback price cards');
    assert.equal(await noInvalidText(b, '#plans'), true);
    const requests = b.state.planRequests;
    b.state.failPlans = false;
    await b.click('#pricing-state button');
    await b.waitFor(priceReady, 'prices after retry');
    assert.ok(b.state.planRequests > requests);
    assert.match(await b.evaluate(cardPrice('indie')), /\$3\.75/);
    assert.equal(await noInvalidText(b, '#main'), true, 'successful retry clears all failure placeholders');
    b.state.failPlans = true;
    await b.evaluate('window.dispatchEvent(new Event("focus"))');
    await b.waitFor('document.querySelector("#pricing-state button")?.innerText.includes("Retry")', 'Retry after refresh failure');
    assert.equal(await b.evaluate('document.querySelectorAll("#plans a[href*=upgrade]").length'), 0, 'a failed refresh cannot sell stale prices');
    b.state.failPlans = false;
    b.state.config.plans.indie.usd = 5.25;
    await b.click('#pricing-state button');
    await b.waitFor(cardPrice('indie') + '?.includes("$5.25")', 'new price after second retry');
  });
});

test('dashboard upgrade retries failed plans, refreshes on reopen and blocks invalid or unavailable checkout', OPTIONS, async () => {
  await withBrowser(async (b) => {
    await b.open('/dashboard?lang=en');
    await b.waitFor('Boolean(document.querySelector(".lic .btn-primary"))', 'synthetic license');
    await b.waitFor('window.__pricingUiRequests.some(r => r.path === "/api/v1/plans") && window.__pricingUiRequests.filter(r => r.path === "/api/v1/plans").every(r => r.settled)', 'initial header plan request');
    b.state.failPlans = true;
    await b.click('.lic .btn-primary');
    await b.waitFor('Array.from(document.querySelectorAll(".modal button")).some(n => n.innerText.includes("Retry"))', 'upgrade Retry');
    assert.equal(await b.evaluate('Array.from(document.querySelectorAll(".modal button")).some(n => /Create order/.test(n.innerText) && !n.disabled)'), false, 'failure does not enable checkout');
    b.state.failPlans = false;
    await b.button('/Retry/', 'document.querySelector(".modal")');
    await b.waitFor('Boolean(document.querySelector("#up-plan"))', 'upgrade controls after retry');
    await b.field('#up-cur', 'USD'); await b.field('#up-months', '12');
    assert.match(await b.evaluate('document.querySelector(".modal .price").innerText'), /\$37\.50/);
    assert.equal((await b.evaluate(checkoutState)).disabled, false);
    await b.button('/^Cancel$/', 'document.querySelector(".modal")');
    b.state.config.plans.indie.usd = 4.75;
    const requests = b.state.planRequests;
    await b.click('.lic .btn-primary');
    await b.waitFor('Boolean(document.querySelector("#up-plan"))', 'reopened upgrade controls');
    await b.field('#up-cur', 'USD'); await b.field('#up-months', '12');
    assert.match(await b.evaluate('document.querySelector(".modal .price").innerText'), /\$47\.50/, 'reopen cannot use cached plans');
    assert.ok(b.state.planRequests > requests);
    await b.button('/^Cancel$/', 'document.querySelector(".modal")');
    for (const [amount, buyable] of [[null, true], [-1, true], [0, true], [73000, false]]) {
      b.state.config.plans.indie.vnd = amount; b.state.config.plans.indie.buyable = buyable;
      await b.click('.lic .btn-primary');
      await b.waitFor('Boolean(document.querySelector("#up-plan"))', 'upgrade controls for invalid/unavailable amount');
      if (!buyable) {
        assert.equal(await b.evaluate('Array.from(document.querySelector("#up-plan").options).some(n => n.value === "indie")'), false, 'unavailable plan is not offered');
        await b.field('#up-plan', 'indie'); // A stale/tampered selection must still be blocked.
      }
      const checkout = await b.evaluate(checkoutState);
      assert.equal(checkout.disabled, true, 'checkout blocked for ' + JSON.stringify({ amount, buyable }));
      assert.equal(await noInvalidText(b, '.modal'), true);
      await b.click('.modal .btn-primary');
      assert.equal(await b.evaluate('window.__pricingUiRequests.filter(r => r.method === "POST" && r.path === "/api/v1/orders").length'), 0);
      await b.button('/^Cancel$/', 'document.querySelector(".modal")');
    }
    assert.equal(b.state.orderPosts.length, 0);
  });
});

test('admin pricing retries loading, previews edits, rejects blank/negative fields and posts only changed values', OPTIONS, async () => {
  await withBrowser(async (b) => {
    b.state.failAdminPlans = true;
    await b.open('/admin?lang=en#plans');
    await b.waitFor('Array.from(document.querySelectorAll(".shell-body button")).some(n => n.innerText.includes("Retry"))', 'admin inline Retry');
    b.state.failAdminPlans = false;
    await b.button('/Retry/', 'document.querySelector(".shell-body")');
    await b.waitFor('Boolean(document.querySelector("#pl-indie-vnd"))', 'admin plan editor');
    const original = b.state.config.plans.indie.vnd;
    for (const invalid of ['', null, '-1']) {
      await b.field('#pl-indie-vnd', invalid);
      await b.click('#save-pricing');
      assert.equal(await b.evaluate('window.__pricingUiRequests.filter(r => r.method === "POST" && r.path === "/api/v1/admin/plans").length'), 0, 'no POST for invalid value ' + JSON.stringify(invalid));
      assert.equal(await b.evaluate('document.querySelector("#pl-indie-vnd").checkValidity()'), false, 'invalid field has native validation');
      await b.field('#pl-indie-vnd', String(original));
    }
    await b.field('#pl-indie-vnd', '90000');
    await b.field('#pl-indie-usd', '4.25');
    const preview = await b.evaluate('document.querySelector(\'[data-preview-plan="indie"]\').innerText');
    assert.match(preview, /90[.,]000/, 'monthly VND preview');
    assert.match(preview, /900[.,]000/, 'annual VND preview');
    assert.match(preview, /\$4\.25/, 'monthly USD preview');
    assert.match(preview, /\$42\.50/, 'annual USD preview');
    assert.equal(await noInvalidText(b, '#pricing-editor'), true);
    await b.screenshot('admin-pricing-en-1440');
    await b.click('#save-pricing');
    await until(() => b.state.adminPosts.length === 1, 'one changed-fields POST');
    assert.deepEqual(b.state.adminPosts[0], { plans: { indie: { vnd: 90000, usd: 4.25 } } });
  });
});

test('pricing, admin editor and upgrade layouts fit 360/768/1440 in both languages/themes', OPTIONS, async () => {
  await withBrowser(async (b) => {
    const fitsViewport = async (selector, label) => {
      await b.evaluate('document.documentElement.dataset.theme = ' + JSON.stringify(label.theme));
      await b.settle();
      const result = await b.evaluate('(() => { const r = document.querySelector(' + JSON.stringify(selector) + ').getBoundingClientRect(); return { viewport: document.documentElement.clientWidth, page: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), left: r.left, right: r.right }; })()');
      const context = JSON.stringify(label);
      assert.ok(result.page <= result.viewport + 1, context + ': page overflows by ' + (result.page - result.viewport) + 'px');
      assert.ok(result.left >= -1 && result.right <= result.viewport + 1, context + ': main content fits');
      assert.equal(await noInvalidText(b, label.page === 'pricing' ? '#main' : selector), true, context + ': valid rendered text');
    };
    for (const language of ['vi', 'en']) for (const theme of ['light', 'dark']) for (const width of [360, 768, 1440]) {
      const label = { language, theme, width };
      await b.open('/pricing?lang=' + language, width);
      await b.waitFor(priceReady, 'responsive plan cards');
      await fitsViewport('#plans', { page: 'pricing', ...label });
      const geometry = await b.evaluate('({ viewport: document.documentElement.clientWidth, page: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), cards: Array.from(document.querySelectorAll("#plans .plan")).map(n => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; }) })');
      assert.equal(geometry.cards.length, 6);
      assert.ok(geometry.cards.every((card) => card.left >= -1 && card.right <= geometry.viewport + 1 && card.width > 150), 'all cards fit ' + language + '/' + theme + '/' + width);
      const capture = (width === 360 && language === 'vi' && theme === 'dark') || (width === 768 && language === 'en' && theme === 'light') || (width === 1440 && language === 'vi' && theme === 'light');
      if (capture) {
        await b.screenshot('pricing-' + language + '-' + theme + '-' + width);
      }
      await b.open('/admin?lang=' + language + '#plans', width);
      await b.waitFor('Boolean(document.querySelector("#pricing-editor"))', 'responsive admin editor');
      await fitsViewport('#pricing-editor', { page: 'admin', ...label });
      if (capture) {
        await b.screenshot('admin-' + language + '-' + theme + '-' + width);
        if (width === 360) {
          await b.evaluate('document.querySelector("#pl-indie-vnd").scrollIntoView({ block: "center", behavior: "instant" })');
          await b.settle();
          await b.screenshot('admin-' + language + '-' + theme + '-' + width + '-editor');
        }
      }
      await b.open('/dashboard?lang=' + language + '&upgrade=indie', width);
      await b.waitFor('Boolean(document.querySelector("#up-plan"))', 'responsive upgrade dialog');
      await fitsViewport('.modal', { page: 'upgrade', ...label });
      if (capture) await b.screenshot('upgrade-' + language + '-' + theme + '-' + width);
    }
  });
});
