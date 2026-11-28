import { adminEntry } from './adminlink.js';
// Shared UI helpers. Rule: user/API data goes into the DOM via textContent / attributes only.
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
export const lang = () => (document.documentElement.getAttribute('data-lang') === 'en' ? 'en' : 'vi');
export const tr = (vi, en) => (lang() === 'en' ? en : vi);

/** el('div', {class:'x', on:{click}}, 'text', child) — strings become text nodes. */
export function el(tag, attrs = {}, ...children) {
  const svg = ['svg', 'path', 'rect', 'circle', 'line', 'g', 'text', 'polyline', 'polygon', 'defs', 'linearGradient', 'stop'].includes(tag);
  const n = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'text') n.textContent = String(v);
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

/** Bilingual inline text: two spans, CSS shows the active language. */
export const bi = (vi, en) => [el('span', { lang: 'vi' }, vi), el('span', { lang: 'en' }, en)];

export function setLang(l) {
  const d = document.documentElement;
  d.setAttribute('data-lang', l);
  d.setAttribute('lang', l);
  try { localStorage.setItem('peerova_lang', l); } catch { /* ignore */ }
  applyLangAttrs();
  document.dispatchEvent(new CustomEvent('langchange', { detail: l }));
}

function applyLangAttrs() {
  const l = lang();
  for (const n of $$('[data-ph-vi]')) n.setAttribute('placeholder', l === 'en' ? n.dataset.phEn : n.dataset.phVi);
  for (const n of $$('[data-aria-vi]')) n.setAttribute('aria-label', l === 'en' ? n.dataset.ariaEn : n.dataset.ariaVi);
  const d = document.documentElement;
  if (d.dataset.titleEn) {
    if (!d.dataset.titleVi) d.dataset.titleVi = document.title;
    document.title = l === 'en' ? d.dataset.titleEn : d.dataset.titleVi;
  }
}

export function toggleTheme() {
  const d = document.documentElement;
  const cur = d.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'light' ? 'dark' : 'light';
  d.setAttribute('data-theme', next);
  try { localStorage.setItem('peerova_theme', next); } catch { /* ignore */ }
  document.dispatchEvent(new CustomEvent('themechange', { detail: next }));
}

// ---------------------------------------------------------------- API
export async function api(method, path, body) {
  const opts = { method, credentials: 'same-origin', headers: { accept: 'application/json' } };
  if (method !== 'GET') {
    opts.headers['content-type'] = 'application/json';
    opts.headers['x-peerova-csrf'] = '1';
    opts.body = JSON.stringify(body || {});
  }
  let res, data = null;
  try {
    res = await fetch(path, opts);
    const t = await res.text();
    data = t ? JSON.parse(t) : null;
  } catch {
    return { ok: false, status: 0, data: { error: 'network' } };
  }
  return { ok: res.ok, status: res.status, data };
}

const ERR = {
  confirm_mismatch: ['Tên xác nhận không khớp.', 'The confirmation name does not match.'],
  bad_name: ['Tên dài 1–60 ký tự.', 'Name must be 1–60 characters.'],
  email_unverified: ['Hãy xác nhận email trước (kiểm tra hộp thư của bạn).', 'Please verify your email first (check your inbox).'],
  bad_token: ['Link không hợp lệ hoặc đã hết hạn.', 'Link invalid or expired.'],
  bad_setting: ['Giá trị cấu hình không hợp lệ', 'Invalid setting value'],
  bad_method: ['Phương thức không hợp lệ.', 'Invalid method.'],
  network: ['Lỗi mạng, thử lại nhé.', 'Network error, please retry.'],
  bad_email: ['Email không hợp lệ.', 'Invalid email.'],
  weak_password: ['Mật khẩu tối thiểu 8 ký tự.', 'Password must be at least 8 characters.'],
  email_taken: ['Email này đã có tài khoản.', 'That email already has an account.'],
  bad_credentials: ['Sai email hoặc mật khẩu.', 'Wrong email or password.'],
  rate_limited: ['Thử nhiều quá, đợi 1 phút rồi thử lại.', 'Too many attempts, wait a minute.'],
  unauthorized: ['Phiên đăng nhập đã hết, đăng nhập lại nhé.', 'Session expired, please log in again.'],
  forbidden: ['Không có quyền.', 'Forbidden.'],
  disabled: ['Tài khoản đã bị khoá.', 'Account disabled.'],
  not_found: ['Không tìm thấy.', 'Not found.'],
  internal: ['Lỗi máy chủ.', 'Server error.'],
};
export const errText = (code) => { const e = ERR[code] || [`Lỗi: ${code}`, `Error: ${code}`]; return tr(e[0], e[1]); };

// ---------------------------------------------------------------- formatting
export function fmtMoney(amount, currency) {
  if (currency === 'VND') return new Intl.NumberFormat('vi-VN').format(amount) + ' ₫';
  return '$' + (amount / 100).toLocaleString('en-US', { minimumFractionDigits: amount % 100 ? 2 : 0 });
}
export function fmtDate(ts, withTime = false) {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  const o = withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' };
  return d.toLocaleString(lang() === 'en' ? 'en-GB' : 'vi-VN', o);
}
export function fmtNum(n) { return new Intl.NumberFormat(lang() === 'en' ? 'en-US' : 'vi-VN').format(n || 0); }

export function toast(msg) {
  const t = el('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast(tr('Đã copy', 'Copied')); }
  catch { toast(tr('Không copy được, hãy chọn và copy thủ công', 'Copy failed, select it manually')); }
}

export function modal(content) {
  const opener = document.activeElement;
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') { // keep keyboard focus inside the dialog
      const f = Array.from(box.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select, textarea')).filter((n) => n.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); if (opener && opener.focus) opener.focus(); };
  const box = el('div', { class: 'card modal', role: 'dialog', 'aria-modal': 'true', tabindex: '-1' }, content);
  const bg = el('div', { class: 'modal-bg', on: { click: (e) => { if (e.target === bg) close(); } } }, box);
  document.addEventListener('keydown', onKey);
  document.body.append(bg);
  setTimeout(() => { const first = box.querySelector('input:not([disabled]), select, button'); (first || box).focus(); }, 0);
  return close;
}

// ---------------------------------------------------------------- tabs ([data-tabs] > .tab[data-tab] + [data-panel])
export function initTabs(root = document) {
  for (const group of $$('[data-tabs]', root)) {
    const tabs = $$('.tab', group);
    const scope = group.closest('[data-tab-scope]') || group.parentElement;
    const show = (id) => {
      for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === id));
      for (const p of $$('[data-panel]', scope)) p.hidden = p.dataset.panel !== id;
      const lbl = $('[data-tab-label]', scope);
      const cur = tabs.find((t) => t.dataset.tab === id);
      if (lbl && cur) lbl.textContent = cur.dataset.file || cur.textContent;
    };
    for (const t of tabs) {
      t.setAttribute('role', 'tab');
      t.addEventListener('click', () => show(t.dataset.tab));
    }
    group.setAttribute('role', 'tablist');
    if (tabs[0]) show(tabs[0].dataset.tab);
  }
  for (const b of $$('[data-copy-from]', root)) {
    b.addEventListener('click', () => {
      const scope = b.closest('[data-tab-scope]') || document;
      const vis = $$(b.dataset.copyFrom, scope).find((n) => !n.closest('[hidden]'));
      if (vis) copyText(vis.textContent);
    });
  }
}

// ---------------------------------------------------------------- brand mark (inline SVG, theme-aware via CSS)
// ---------------------------------------------------------------- brand mark (inline SVG, theme-aware via CSS)
/** The Peerova mark: a "P" drawn as one direct path from peer A to peer B, piercing a NAT barrier. Same geometry as /brand/logo-mark.svg. */
export function brandMark(size = 28, cls = '') {
  const id = 'pm' + Math.random().toString(36).slice(2, 8);
  return el('svg', { viewBox: '0 0 64 64', width: size, height: size, class: ('brand-mark ' + cls).trim(), 'aria-hidden': 'true', focusable: 'false' },
    el('defs', {}, el('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: 14, y1: 54, x2: 48, y2: 12 },
      el('stop', { offset: 0, class: 'bm-stop-a' }), el('stop', { offset: 1, class: 'bm-stop-b' }))),
    el('rect', { class: 'bm-wall', x: 34.5, y: 22.5, width: 6.5, height: 5, rx: 2.5 }),
    el('rect', { class: 'bm-wall', x: 53, y: 22.5, width: 6.5, height: 5, rx: 2.5 }),
    el('path', { d: 'M14 48V18A6 6 0 0 1 20 12H34A13 13 0 0 1 34 38H31', fill: 'none', stroke: `url(#${id})`, 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
    el('circle', { class: 'bm-a', cx: 14, cy: 52, r: 7 }),
    el('circle', { class: 'bm-b', cx: 27, cy: 38, r: 6.5 }));
}
/** Wordmark "Peerova" as monoline paths (stroke = currentColor; the "v" carries the brand gradient). */
export function brandWord(height = 22) {
  const id = 'bw' + Math.random().toString(36).slice(2, 8);
  const ink = ['M2.5 32V2.5H12A9 9 0 0 1 12 20.5H2.5', 'M28.5 20H48.5A10 10 0 1 0 45.57 27.07', 'M54.5 20H74.5A10 10 0 1 0 71.57 27.07',
    'M80.5 32V8M80.5 19A10 10 0 0 1 90.5 9H93', 'M119.5 20A10 10 0 1 1 99.5 20A10 10 0 1 1 119.5 20', 'M153.5 20A10 10 0 1 1 173.5 20A10 10 0 1 1 153.5 20M173.5 8V32'];
  return el('svg', { viewBox: '-1 -1 179 37', height, width: Math.round(height * 179 / 37), class: 'brand-word', 'aria-label': 'Peerova', role: 'img' },
    el('defs', {}, el('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: 128, y1: 8, x2: 148, y2: 32 },
      el('stop', { offset: 0, class: 'bm-stop-a' }), el('stop', { offset: 1, class: 'bm-stop-b' }))),
    el('g', { fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', stroke: 'currentColor' },
      ...ink.map((d) => el('path', { d })), el('path', { d: 'M128 8L138 32L148 8', stroke: `url(#${id})` })));
}
export const brandLockup = (size = 28) => [brandMark(size), brandWord(Math.round(size * 0.62))];

// ---------------------------------------------------------------- chrome (header/footer)
const NAV = [
  ['/#features', 'Tính năng', 'Features'],
  ['/pricing', 'Bảng giá', 'Pricing'],
  ['/docs', 'Tài liệu', 'Docs'],
  ['/developers', 'Lập trình viên', 'Developers'],
  ['/connect', 'Mã kết nối', 'Connect code'],
  ['/download', 'Tải về', 'Download'],
];

function header() {
  const links = el('nav', { class: 'nav-links', id: 'nav-links' },
    NAV.map(([href, vi, en]) => { const on = location.pathname === href || (href === '/developers' && location.pathname.startsWith('/developers/')); return el('a', { href, class: on ? 'active' : null, 'aria-current': on ? 'page' : null }, ...bi(vi, en)); }),
    el('a', { href: '/login', class: 'mobile-only', id: 'm-login' }, ...bi('Đăng nhập', 'Log in')),
    el('a', { href: '/signup', class: 'mobile-only', id: 'm-cta' }, el('span', { lang: 'vi' }, 'Dùng thử ', trialSpan(), ' ngày'), el('span', { lang: 'en' }, 'Start free trial')));
  const account = el('div', { class: 'nav-right' },
    el('button', { class: 'icon-btn', type: 'button', title: 'Tiếng Việt / English', on: { click: () => setLang(lang() === 'vi' ? 'en' : 'vi') } },
      el('span', { lang: 'vi' }, 'EN'), el('span', { lang: 'en' }, 'VI')),
    el('button', { class: 'icon-btn', type: 'button', 'data-aria-vi': 'Đổi giao diện sáng/tối', 'data-aria-en': 'Toggle light/dark', on: { click: toggleTheme } },
      el('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' },
        el('circle', { cx: 12, cy: 12, r: 4.2 }), el('path', { d: 'M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4' }))),
    el('a', { class: 'btn btn-ghost btn-sm', href: '/login', id: 'nav-login' }, ...bi('Đăng nhập', 'Log in')),
    el('a', { class: 'btn btn-primary btn-sm', href: '/signup', id: 'nav-cta' }, el('span', { lang: 'vi' }, 'Dùng thử ', trialSpan(), ' ngày'), el('span', { lang: 'en' }, 'Start free trial')),
    el('button', { class: 'icon-btn menu-btn', type: 'button', 'aria-label': 'Menu', 'aria-controls': 'nav-links', 'aria-expanded': 'false',
      on: { click: (e) => setMenu(!links.classList.contains('open'), e.currentTarget) } }, '☰'));
  function setMenu(open, btnEl) {
    links.classList.toggle('open', open);
    document.documentElement.classList.toggle('menu-open', open);
    const b = btnEl || account.querySelector('.menu-btn');
    if (b) { b.setAttribute('aria-expanded', String(open)); b.textContent = open ? '✕' : '☰'; }
  }
  links.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && links.classList.contains('open')) setMenu(false); });
  matchMedia('(min-width: 861px)').addEventListener('change', (m) => { if (m.matches) setMenu(false); });
  return el('div', { class: 'wrap nav' },
    el('a', { class: 'brand', href: '/', 'aria-label': 'peerova' }, ...brandLockup(30)),
    links, account);
}

function footer() {
  return el('div', { class: 'wrap footer-grid' },
    el('div', {},
      el('div', { class: 'brand' }, ...brandLockup(26)),
      el('p', { class: 'small' }, ...bi('Kết nối trực tiếp, mã hoá đầu-cuối.', 'Direct connections, end-to-end encrypted.')),
      el('p', { class: 'small' }, '© ' + new Date().getFullYear() + ' Peerova')),
    el('nav', {},
      el('a', { href: '/pricing' }, ...bi('Bảng giá', 'Pricing')),
      el('a', { href: '/docs' }, ...bi('Tài liệu', 'Docs')),
      el('a', { href: '/download' }, ...bi('Tải về', 'Download')),
      el('a', { href: '/legal/terms' }, ...bi('Điều khoản', 'Terms')),
      el('a', { href: '/legal/privacy' }, ...bi('Quyền riêng tư', 'Privacy')),
      el('a', { href: '/brand' }, ...bi('Thương hiệu', 'Brand'))));
}

export let me = null;
export async function loadMe() {
  const r = await api('GET', '/api/v1/session');
  me = r.ok ? r.data.user : null;
  return me;
}

// ---------------------------------------------------------------- live plan numbers
// Pages keep static fallback numbers (no-JS / SEO) inside <span data-plan="plan.field">; they are replaced on load
// with the effective values from /api/v1/plans, so admin edits show up everywhere without a rebuild.
let plansPromise = null;
export function loadPlans() {
  // Deduplicate concurrent requests, but never retain stale prices or a failed request.
  if (!plansPromise) plansPromise = fetch('/api/v1/plans', { cache: 'no-store', credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null).finally(() => { plansPromise = null; });
  return plansPromise;
}
export async function bindPlans(root = document, data = null) {
  const nodes = root.querySelectorAll('[data-plan]');
  if (!nodes.length) return;
  const d = data || await loadPlans();
  for (const n of nodes) {
    const [k, f] = n.dataset.plan.split('.');
    const v = d && d.plans && d.plans[k] && d.plans[k][f];
    if (typeof v !== 'number' || !Number.isFinite(v)) { n.textContent = '—'; continue; }
    const en = (n.closest('[lang]') || document.documentElement).getAttribute('lang') === 'en';
    n.textContent = new Intl.NumberFormat(en ? 'en-US' : 'vi-VN').format(v);
  }
  if (d && d.contact) for (const a of root.querySelectorAll('[data-site="contact_email"]')) { a.textContent = d.contact; if (a.tagName === 'A') a.setAttribute('href', `mailto:${d.contact}`); }
}
const trialSpan = () => el('span', { 'data-plan': 'trial.days' }, '14');

export function initChrome({ checkSession = true } = {}) {
  const h = $('#site-header');
  if (h) { h.classList.add('site-header'); h.replaceChildren(header()); }
  const f = $('#site-footer');
  if (f) { f.classList.add('site-footer'); f.replaceChildren(footer()); }
  applyLangAttrs();
  bindPlans();
  if (checkSession) {
    loadMe().then((u) => {
      if (!u) return;
      const login = $('#nav-login'), cta = $('#nav-cta');
      if (login) login.classList.add('hidden');
      if (cta) { cta.setAttribute('href', '/dashboard'); cta.replaceChildren(...bi('Bảng điều khiển', 'Dashboard')); }
      const ml = $('#m-login'), mc = $('#m-cta');
      if (ml) ml.classList.add('hidden');
      if (mc) { mc.setAttribute('href', '/dashboard'); mc.replaceChildren(...bi('Bảng điều khiển', 'Dashboard')); }
      if (adminEntry(u) === 'open') {
        if (cta && !$('#nav-admin')) cta.before(el('a', { class: 'btn btn-ghost btn-sm', href: '/admin', id: 'nav-admin' }, ...bi('Quản trị', 'Admin')));
        if (mc && !$('#m-admin')) mc.after(el('a', { href: '/admin', class: 'mobile-only', id: 'm-admin' }, ...bi('Quản trị', 'Admin')));
        applyLangAttrs();
      }
    });
  }
}

/**
 * Responsive table: heads = [[vi, en] | string], rows = arrays of cells (string | Node | Node[]).
 * On narrow screens CSS turns each row into a card, using data-label for the cell captions.
 */
export function rtable(heads, rows, { empty } = {}) {
  const labels = heads.map((h) => (Array.isArray(h) ? tr(h[0], h[1]) : h));
  if (!rows.length && empty) return el('div', { class: 'empty' }, empty);
  return el('div', { class: 'table-wrap rt' }, el('table', {},
    el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, ...(Array.isArray(h) ? bi(h[0], h[1]) : [h]))))),
    el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c, i) => el('td', { 'data-label': labels[i] || '' }, c)))))));
}

/**
 * Tab shell: horizontally scrollable segmented tab bar on mobile, sidebar on >=768px (CSS).
 * tabs: [{ id, label: [vi, en] }]. Active tab is kept in location.hash.
 */
export function tabShell(tabs, onSelect, ariaLabel = 'Sections') {
  const ids = tabs.map((t) => t.id);
  let active = ids.includes(location.hash.slice(1)) ? location.hash.slice(1) : ids[0];
  const nav = el('nav', { class: 'seg-nav', role: 'tablist', 'aria-label': ariaLabel, 'aria-orientation': 'horizontal' });
  const body = el('div', { class: 'shell-body', role: 'tabpanel', tabindex: '-1' });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function render() {
    nav.replaceChildren(...tabs.map((t) => el('button', {
      class: 'seg-tab', role: 'tab', type: 'button', id: `tab-${t.id}`, 'aria-selected': String(t.id === active), tabindex: t.id === active ? '0' : '-1',
      on: {
        click: () => select(t.id),
        keydown: (e) => {
          const i = ids.indexOf(t.id);
          const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: ids.length - 1 }[e.key];
          if (next === undefined) return;
          e.preventDefault();
          select(ids[(next + ids.length) % ids.length]);
          nav.querySelector(`#tab-${ids[(next + ids.length) % ids.length]}`).focus();
        },
      },
    }, ...bi(t.label[0], t.label[1]))));
    const b = nav.querySelector(`#tab-${active}`);
    if (b && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' });
  }
  function select(id) {
    active = id;
    body.setAttribute('aria-labelledby', `tab-${id}`);
    history.replaceState(null, '', `${location.pathname}${location.search}#${id}`);
    render();
    onSelect(id);
  }
  render();
  return { node: el('div', { class: 'shell' }, nav, body), body, select, get active() { return active; } };
}

/** Page header: mark + title + subtitle, actions stack full-width on mobile (CSS). */
export function pageHead(titleVi, titleEn, sub, actions = []) {
  return el('div', { class: 'page-head' },
    el('div', { class: 'page-title' }, brandMark(36), el('div', {}, el('h1', {}, ...bi(titleVi, titleEn)), sub ? el('div', { class: 'sub' }, sub) : null)),
    el('div', { class: 'page-actions' }, actions));
}

// ---------------------------------------------------------------- project rename / delete dialogs (dashboard + admin)
/** Rename dialog; `save(name)` returns an api() result. */
export function renameProjectDialog(project, save, done) {
  const input = el('input', { type: 'text', maxlength: 60, value: project.name, 'aria-label': tr('Tên dự án', 'Project name') });
  const msg = el('div', { class: 'form-msg', role: 'alert' });
  const content = el('form', { on: { submit: async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || name.length > 60) { msg.className = 'form-msg err'; msg.textContent = tr('Tên dài 1–60 ký tự.', 'Name must be 1–60 characters.'); return; }
    const r = await save(name);
    if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = errText(r.data && r.data.error); return; }
    close(); toast(tr('Đã đổi tên dự án', 'Project renamed')); done && done();
  } } },
  el('h3', {}, ...bi('Đổi tên dự án', 'Rename project')), input, msg,
  el('div', { class: 'page-actions' }, el('button', { class: 'btn btn-primary', type: 'submit' }, ...bi('Lưu', 'Save')),
    el('button', { class: 'btn', type: 'button', on: { click: () => close() } }, ...bi('Huỷ', 'Cancel'))));
  const close = modal(content);
  input.focus(); input.select();
}

/** Delete dialog: explains the consequences and requires typing the project name. `del(confirm)` returns an api() result. */
export function deleteProjectDialog(project, del, done, { admin = false } = {}) {
  const input = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', 'aria-label': tr('Nhập tên dự án để xác nhận', 'Type the project name to confirm') });
  const force = admin ? el('input', { type: 'checkbox', id: 'force-del' }) : null;
  const msg = el('div', { class: 'form-msg', role: 'alert' });
  const go = el('button', { class: 'btn btn-danger', type: 'submit', disabled: true }, ...bi('Xoá vĩnh viễn', 'Delete permanently'));
  input.addEventListener('input', () => { go.disabled = input.value.trim() !== project.name; });
  const content = el('form', { on: { submit: async (e) => {
    e.preventDefault();
    if (input.value.trim() !== project.name) return;
    go.disabled = true;
    const r = await del(input.value.trim(), force ? force.checked : false);
    go.disabled = false;
    if (!r.ok) {
      msg.className = 'form-msg err';
      msg.textContent = r.data && r.data.error === 'project_has_paid_license'
        ? tr('Dự án còn license trả phí đang hiệu lực nên chưa thể xoá. Hãy chờ license hết hạn hoặc liên hệ hỗ trợ.', 'This project still has an active paid license, so it cannot be deleted yet. Wait until it expires or contact support.')
        : errText(r.data && r.data.error);
      return;
    }
    close(); toast(tr('Đã xoá dự án', 'Project deleted')); done && done();
  } } },
  el('h3', {}, ...bi('Xoá dự án', 'Delete project'), ' ', el('span', { class: 'mono small' }, project.name)),
  el('ul', { class: 'small text-2' },
    el('li', {}, ...bi('Mọi license của dự án bị thu hồi: server đang dùng key sẽ ngừng hoạt động.', 'Every license of the project is revoked: servers using its keys stop working.')),
    el('li', {}, ...bi('Đơn hàng chưa thanh toán bị huỷ.', 'Unpaid orders are cancelled.')),
    el('li', {}, ...bi('Dịch vụ chia sẻ và mã kết nối của dự án bị gỡ.', 'The project\'s shared services and connect codes are removed.')),
    el('li', {}, ...bi('Không thể hoàn tác.', 'This cannot be undone.'))),
  el('label', {}, ...bi('Nhập tên dự án để xác nhận:', 'Type the project name to confirm:'), ' ', el('b', { class: 'mono' }, project.name)), input,
  force ? el('label', { class: 'row-inline small', for: 'force-del' }, force, ...bi('Xoá kể cả khi còn license trả phí (quản trị)', 'Delete even with active paid licenses (admin)')) : '',
  msg,
  el('div', { class: 'page-actions' }, go, el('button', { class: 'btn', type: 'button', on: { click: () => close() } }, ...bi('Huỷ', 'Cancel'))));
  const close = modal(content);
  input.focus();
}
