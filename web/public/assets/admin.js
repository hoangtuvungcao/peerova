import { lineChart } from './charts.js';
import { planAmount } from './plan-prices.js';
import { $, el, bi, tr, api, errText, initChrome, renameProjectDialog, deleteProjectDialog, fmtDate, fmtMoney, fmtNum, toast, copyText, modal, rtable, tabShell, pageHead } from './common.js?v=20261128';

initChrome();
const app = $('#app');
let body = el('div', {});
let me = null;
let current = () => {};

const PLAN_KEYS = ['dev', 'trial', 'indie', 'pro', 'studio', 'enterprise'];
const badge = (cls, ...t) => el('span', { class: `badge ${cls}` }, ...t);
const btn = (label, onClick, cls = '') => el('button', { class: `btn btn-sm ${cls}`, type: 'button', on: { click: onClick } }, ...label);

async function call(method, path, payload) {
  const r = await api(method, path, payload);
  if (!r.ok) {
    toast(errText(r.data && r.data.error) + (r.data && r.data.detail ? ` (${r.data.detail})` : ''));
    if (method === 'GET') body.replaceChildren(el('div', { class: 'admin-load-state', role: 'alert' },
      el('h2', {}, ...bi('Chưa tải được dữ liệu', 'Could not load this section')),
      el('p', { class: 'text-2' }, errText(r.data && r.data.error)),
      btn(bi('Thử lại', 'Retry'), () => current(), 'btn-primary')));
  }
  return r;
}

/** Filter/search bar: always open on wide screens, collapsible on phones (open when a filter is active). */
function filters(fields, onApply, active = false) {
  const f = el('form', { class: 'filters', on: { submit: (e) => { e.preventDefault(); onApply(); } } }, ...fields,
    el('button', { class: 'btn', type: 'submit' }, ...bi('Lọc', 'Apply')));
  const d = el('details', { class: 'filter-bar' }, el('summary', {}, ...bi('Tìm kiếm & bộ lọc', 'Search & filters')), f);
  if (active || matchMedia('(min-width: 768px)').matches) d.open = true;
  return d;
}
/** Row actions: normal actions first, destructive ones pushed to the end and visually separated. */
const rowActions = (...btns) => el('div', { class: 'row-actions' }, ...btns.filter(Boolean));
const toolbar = (...kids) => el('div', { class: 'toolbar' }, ...kids);
let fieldId = 0;
const field = (label, input) => {
  if (!input.id) input.id = `admin-field-${++fieldId}`;
  return el('div', {}, el('label', { for: input.id }, ...label), input);
};

function linkBox(title, url) {
  const content = el('div', {});
  const close = modal(content);
  content.append(el('h3', {}, ...title),
    el('p', { class: 'small text-2' }, ...bi('Link dùng một lần, hết hạn sau 24 giờ. Gửi cho người dùng qua kênh riêng tư.', 'Single-use link, expires in 24 hours. Send it to the user privately.')),
    el('div', { class: 'key-box' }, el('code', {}, url), btn(['Copy'], () => copyText(url), 'btn-primary')),
    el('p', {}), btn(['OK'], close));
}

// ================================================================== overview (KPIs)
async function overview() {
  const r = await call('GET', '/api/v1/admin/overview');
  if (!r.ok) return;
  const d = r.data;
  const money = (vnd, usd) => [fmtMoney(vnd, 'VND'), usd ? el('span', { class: 'kpi-alt' }, ' + ' + fmtMoney(usd, 'USD')) : ''];
  const kpi = (label, value, sub, tone = '') => el('div', { class: `kpi card ${tone}` },
    el('div', { class: 'kpi-label' }, ...label), el('div', { class: 'kpi-value' }, ...[].concat(value)), sub ? el('div', { class: 'kpi-sub' }, ...sub) : null);
  const plans = Object.entries(d.licenses_by_plan || {}).sort((a, b) => b[1] - a[1]);
  const maxPlan = Math.max(1, ...plans.map((x) => x[1]));
  const planBars = el('div', { class: 'plan-bars' }, plans.length ? plans.map(([k, v]) => el('div', { class: 'plan-bar' },
    el('span', { class: 'mono small' }, k), el('span', { class: 'bar' }, (() => { const i = el('i'); i.style.width = `${Math.round((v / maxPlan) * 100)}%`; return i; })()), el('b', {}, fmtNum(v))))
    : el('p', { class: 'small muted' }, '—'));
  const series = d.series || [];
  const sys = [
    [bi('Server online', 'Servers online'), fmtNum(d.servers_online), bi(`${fmtNum(d.servers_active)} hoạt động trong 8 ngày`, `${fmtNum(d.servers_active)} active in 8 days`)],
    [bi('Người chơi đang kết nối', 'Players connected'), fmtNum(d.ccu_now), bi('báo cáo trong 30 phút qua', 'reported in the last 30 min')],
    [bi('Dịch vụ chia sẻ đang chạy', 'Live shared services'), fmtNum(d.lobbies_live || 0), bi(`${fmtNum(d.players_online || 0)} người trong các dịch vụ`, `${fmtNum(d.players_online || 0)} people in them`)],
    [bi('Máy chủ đang công bố', 'Servers announced'), fmtNum(d.rdv_servers || 0), bi('kết nối qua website trong 30 giây', 'via the website, last 30 s')],
  ];
  body.replaceChildren(
    el('section', { class: 'admin-section' },
      el('h2', { class: 'section-title' }, ...bi('Doanh thu', 'Revenue')),
      el('div', { class: 'kpi-grid' },
        kpi(bi('Hôm nay', 'Today'), money(d.revenue_today_vnd || 0, d.revenue_today_usd_cents || 0), bi('giờ Việt Nam', 'Vietnam time')),
        kpi(bi('Tháng này', 'This month'), money(d.revenue_month_vnd || 0, d.revenue_month_usd_cents || 0), bi(`tổng: ${fmtMoney(d.revenue_vnd, 'VND')}`, `all time: ${fmtMoney(d.revenue_vnd, 'VND')}`)),
        kpi(['MRR'], money(d.mrr_vnd, d.mrr_usd_cents), bi('gói trả phí còn hạn, quy về tháng', 'active paid terms per month')),
        kpi(bi('Đơn chờ thanh toán', 'Pending orders'), fmtNum(d.orders_pending), d.orders_pending ? [el('a', { href: '#orders', on: { click: (e) => { e.preventDefault(); goTab('orders'); } } }, ...bi('Xem đơn →', 'View orders →'))] : bi('không có', 'none'), d.orders_pending ? 'tone-warn' : ''))),
    el('section', { class: 'admin-section' },
      el('h2', { class: 'section-title' }, ...bi('Khách hàng & license', 'Customers & licenses')),
      el('div', { class: 'kpi-grid' },
        kpi(bi('Người dùng', 'Users'), fmtNum(d.users), bi(`+${fmtNum(d.new_users_today || 0)} hôm nay · +${fmtNum(d.new_users_7d || 0)} trong 7 ngày`, `+${fmtNum(d.new_users_today || 0)} today · +${fmtNum(d.new_users_7d || 0)} in 7 days`)),
        kpi(bi('Khách trả phí', 'Paying customers'), fmtNum(d.paying_users), bi(`chuyển đổi ${(d.conversion_trial_to_paid * 100).toFixed(1)}%`, `${(d.conversion_trial_to_paid * 100).toFixed(1)}% conversion`)),
        el('div', { class: 'kpi card kpi-wide' }, el('div', { class: 'kpi-label' }, ...bi(`License đang chạy · ${fmtNum(d.licenses_active)}`, `Active licenses · ${fmtNum(d.licenses_active)}`)), planBars))),
    el('section', { class: 'admin-section' },
      el('h2', { class: 'section-title' }, ...bi('30 ngày qua', 'Last 30 days')),
      el('div', { class: 'chart-grid' },
        el('div', { class: 'card' }, el('h3', {}, ...bi('Doanh thu VND / ngày', 'VND revenue / day')), lineChart(series, 'revenue_vnd', 'VND')),
        el('div', { class: 'card' }, el('h3', {}, ...bi('Đăng ký mới / ngày', 'New signups / day')), lineChart(series, 'signups', tr('đăng ký', 'signups'))))),
    el('section', { class: 'admin-section' },
      el('h2', { class: 'section-title' }, ...bi('Hệ thống', 'System')),
      el('div', { class: 'kpi-grid' }, sys.map(([l, v, sub]) => kpi(l, v, sub))),
      d.users_suspended ? el('p', { class: 'small muted' }, ...bi(`${fmtNum(d.users_suspended)} tài khoản đang bị khoá.`, `${fmtNum(d.users_suspended)} accounts suspended.`)) : ''),
    el('section', { class: 'admin-section' }, await mailPanel()));
}

async function mailPanel() {
  const m = await api('GET', '/api/v1/admin/mail');
  const st = m.ok ? m.data : { configured: false };
  const out = el('div', { class: 'form-msg' });
  return el('div', { class: 'card mail-panel' },
    el('div', { class: 'lic-top' }, el('h3', {}, 'Email (SMTP)'),
      st.configured ? el('span', { class: 'badge ok' }, ...bi('Đã cấu hình', 'Configured')) : el('span', { class: 'badge warn' }, ...bi('Chưa cấu hình', 'Not configured'))),
    el('p', { class: 'small text-2' }, st.configured ? `${st.host}:${st.port} (${st.tls}) · ${st.user} · From: ${st.from}`
      : tr('Chưa cấu hình máy chủ gửi thư trên server (xem tài liệu vận hành). Khi chưa có, link đặt lại mật khẩu do admin tạo vẫn dùng được.', 'No outgoing mail server is configured on the server (see the operations guide). Until then, admin-generated reset links still work.')),
    el('div', { class: 'page-actions' },
      btn(bi('Gửi email thử', 'Send test email'), async () => {
        out.className = 'form-msg'; out.textContent = '…';
        const r = await api('POST', '/api/v1/admin/mail/test', {});
        out.className = 'form-msg ' + (r.ok ? 'ok' : 'err');
        out.textContent = r.ok ? tr(`Đã gửi tới ${r.data.to} (SMTP ${r.data.code}).`, `Sent to ${r.data.to} (SMTP ${r.data.code}).`)
          : (r.data && r.data.detail ? `SMTP ${r.data.code || ''}: ${r.data.detail}` : errText(r.data && r.data.error));
      }, 'btn-primary'),
      btn(bi('Chạy nhắc hạn ngay', 'Run expiry reminders now'), async () => {
        const r = await call('POST', '/api/v1/admin/reminders/run', {});
        if (r.ok) { out.className = 'form-msg ok'; out.textContent = tr(`Đã gửi ${r.data.sent.length} email nhắc hạn.`, `Sent ${r.data.sent.length} reminder email(s).`); }
      })),
    out);
}

// ================================================================== users
async function users(q = '') {
  const qi = el('input', { type: 'search', value: q, placeholder: 'email / id' });
  const r = await call('GET', '/api/v1/admin/users?q=' + encodeURIComponent(q));
  if (!r.ok) return;
  body.replaceChildren(
    toolbar(el('h2', { class: 'section-title' }, ...bi(`Người dùng · ${r.data.users.length}`, `Users · ${r.data.users.length}`)), btn(bi('+ Tạo người dùng', '+ New user'), () => createUserModal(), 'btn-primary')),
    filters([field(bi('Tìm', 'Search'), qi)], () => users(qi.value.trim()), !!q),
    rtable(['ID', 'Email', ['Tên', 'Name'], 'License', ['Trạng thái', 'Status'], ['Đăng ký', 'Joined'], ['Đăng nhập', 'Last login'], ''],
      r.data.users.map((u) => [
        el('span', { class: 'mono small' }, u.id), [u.email, u.is_admin ? ' ' : '', u.is_admin ? badge('accent', 'admin') : ''], u.name || '—', String(u.licenses),
        u.disabled ? badge('bad', ...bi('Đã khoá', 'Suspended')) : badge('ok', ...bi('Hoạt động', 'Active')),
        fmtDate(u.created_at), fmtDate(u.last_login, true),
        rowActions(btn(bi('Chi tiết', 'Details'), () => userDetail(u.id), 'btn-primary')),
      ]), { empty: tr('Không có kết quả.', 'No results.') }));
  current = () => users(q);
}

function createUserModal() {
  const email = el('input', { type: 'email', required: true });
  const name = el('input', { maxlength: 80 });
  const trial = el('input', { type: 'checkbox', checked: true, class: 'chk' });
  const msg = el('div', { class: 'form-msg' });
  const content = el('div', {});
  const close = modal(content);
  content.append(el('h3', {}, ...bi('Tạo người dùng', 'Create user')),
    el('div', { class: 'field' }, el('label', {}, 'Email'), email), el('div', { class: 'field' }, el('label', {}, ...bi('Tên', 'Name')), name),
    el('label', { class: 'row-inline' }, trial, ' ', ...bi('Tạo kèm license dùng thử', 'Also create a trial license')), msg,
    el('div', { class: 'actions' }, btn(bi('Tạo', 'Create'), async () => {
      const r = await api('POST', '/api/v1/admin/users', { email: email.value.trim(), name: name.value.trim(), with_trial: trial.checked });
      if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = errText(r.data && r.data.error); return; }
      close();
      linkBox(bi('Đã tạo — gửi link đặt mật khẩu', 'Created — send the set-password link'), r.data.reset_url);
      if (r.data.trial_key) toast(tr('Trial key: ', 'Trial key: ') + r.data.trial_key);
      current();
    }, 'btn-primary'), btn(bi('Huỷ', 'Cancel'), close)));
}

async function userDetail(id) {
  const r = await call('GET', `/api/v1/admin/users/${encodeURIComponent(id)}`);
  if (!r.ok) return;
  const { user: u, view, audit } = r.data;
  const content = el('div', {});
  const close = modal(content);
  const act = async (payload, confirmMsg) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    const rr = await call('POST', `/api/v1/admin/users/${encodeURIComponent(u.id)}`, payload);
    if (!rr.ok) return;
    if (rr.data.reset_url) linkBox(bi('Link đặt lại mật khẩu', 'Password reset link'), rr.data.reset_url);
    else toast(tr('Đã cập nhật', 'Updated'));
    close(); current(); if (!rr.data.reset_url) userDetail(u.id);
  };
  const nameIn = el('input', { value: u.name || '', maxlength: 80 });
  const emailIn = el('input', { type: 'email', value: u.email });
  content.closest('.modal').classList.add('modal-wide');
  content.append(
    el('div', { class: 'lic-top' }, el('h3', {}, u.email), u.disabled ? badge('bad', ...bi('Đã khoá', 'Suspended')) : badge('ok', ...bi('Hoạt động', 'Active'))),
    el('p', { class: 'mono small muted' }, `${u.id} · ${tr('đăng ký', 'joined')} ${fmtDate(u.created_at)} · ${u.active_sessions} ${tr('phiên', 'sessions')}`),
    el('div', { class: 'actions' },
      u.disabled ? btn(bi('Mở khoá', 'Unsuspend'), () => act({ action: 'unsuspend' }))
        : btn(bi('Khoá tài khoản', 'Suspend'), () => act({ action: 'suspend' }, tr('Khoá và đăng xuất người dùng này?', 'Suspend and sign out this user?')), 'btn-danger'),
      btn(bi('Link đặt lại mật khẩu', 'Reset-password link'), () => act({ action: 'reset_link' })),
      btn(bi('Đăng xuất mọi nơi', 'Sign out everywhere'), () => act({ action: 'logout_all' })),
      btn(bi('Xoá', 'Delete'), async () => {
        if (!confirm(tr('Xoá vĩnh viễn người dùng và license (chỉ khi chưa có đơn đã trả)?', 'Permanently delete the user and licenses (only if no paid orders)?'))) return;
        const rr = await call('DELETE', `/api/v1/admin/users/${encodeURIComponent(u.id)}`);
        if (rr.ok) { close(); current(); }
      }, 'btn-danger')),
    el('h4', {}, ...bi('Sửa thông tin', 'Edit')),
    el('div', { class: 'row' }, field(bi('Tên', 'Name'), nameIn), field(['Email'], emailIn),
      btn(bi('Lưu', 'Save'), () => act({ action: 'update', name: nameIn.value, email: emailIn.value }), 'btn-primary')),
    el('h4', {}, ...bi('Xem như người dùng (chỉ đọc)', 'View as user (read-only)')),
    el('div', { class: 'readonly-banner' }, ...bi('CHẾ ĐỘ CHỈ ĐỌC — không thao tác thay người dùng', 'READ-ONLY — no actions on behalf of the user')),
    ...(view.notifications.length ? [el('div', { class: 'notifs' }, view.notifications.map((n) => el('div', { class: `notif ${n.level}` }, `${n.type}${n.license_id ? ' · ' + n.license_id : ''}${n.days_left ? ' · ' + n.days_left + 'd' : ''}`)))] : []),
    ...view.projects.map((p) => el('div', { class: 'lic' }, el('b', {}, p.name), el('span', { class: 'mono small muted' }, ' ' + p.id),
      el('div', { class: 'proj-actions' },
        btn(bi('Đổi tên', 'Rename'), () => renameProjectDialog(p, (name) => call('POST', `/api/v1/admin/projects/${p.id}`, { name }), () => userDetail(id))),
        btn(bi('Xoá dự án', 'Delete project'), () => deleteProjectDialog(p, (confirm, force) => api('DELETE', `/api/v1/admin/projects/${p.id}`, { confirm, force }), () => userDetail(id), { admin: true }), 'btn-danger-ghost')),
      rtable(['License', ['Gói', 'Plan'], 'srv', 'CCU', ['Đang dùng', 'In use'], ['Hết hạn', 'Expires'], ['Trạng thái', 'Status'], ''],
        p.licenses.map((l) => [el('span', { class: 'mono small' }, l.id), l.plan, String(l.srv), fmtNum(l.ccu), String(l.active_servers), fmtDate(l.expires_at), l.status,
          btn(bi('Máy', 'Machines'), () => machinesModal(l.id))])))),
    el('h4', {}, ...bi('Đơn hàng', 'Orders')),
    rtable([['Mã', 'Code'], ['Gói', 'Plan'], ['Số tiền', 'Amount'], ['Trạng thái', 'Status'], ['Ngày', 'Date']],
      view.orders.map((o) => [el('a', { class: 'mono', href: `/invoice?code=${o.code}` }, o.code), `${o.plan} × ${o.months}`, fmtMoney(o.amount, o.currency), o.status, fmtDate(o.created_at)]),
      { empty: tr('Chưa có đơn.', 'No orders.') }),
    el('h4', {}, ...bi('Nhật ký', 'Audit')),
    rtable([['Thời gian', 'Time'], 'Actor', 'Action'], audit.slice(0, 20).map((e) => [fmtDate(e.ts, true), e.actor, e.action]), { empty: '—' }),
    el('p', {}), btn(bi('Đóng', 'Close'), close));
}

// ================================================================== licenses
async function machinesModal(licenseId) {
  const r = await call('GET', `/api/v1/admin/licenses/${encodeURIComponent(licenseId)}/activations`);
  if (!r.ok) return;
  const content = el('div', {});
  const close = modal(content);
  content.closest('.modal').classList.add('modal-wide');
  const doAct = async (a, action) => {
    if (action === 'kick' && !confirm(tr('Đá máy này ra (xoá activation, giải phóng slot; máy có thể kết nối lại sau)?', 'Kick this machine (forget it, free the slot; it may reconnect later)?'))) return;
    const rr = await call('POST', `/api/v1/admin/activations/${a.id}`, { action });
    if (rr.ok) { close(); machinesModal(licenseId); }
  };
  content.append(el('h3', {}, ...bi('Máy / activations', 'Machines / activations')), el('p', { class: 'mono small muted' }, `${licenseId} · srv ${r.data.srv}`),
    rtable(['Machine ID', 'Host', ['Phiên bản', 'Version'], 'IP', ['Lần đầu', 'First seen'], ['Lần cuối', 'Last seen'], 'CCU', ['Trạng thái', 'Status'], ''],
      r.data.activations.map((a) => [el('span', { class: 'mono small', title: a.mid }, a.mid.slice(0, 16) + '…'), a.hostname || '—', a.version || '—', el('span', { class: 'mono small' }, a.ip || '—'),
        fmtDate(a.first_seen, true), fmtDate(a.last_seen, true), fmtNum(a.ccu),
        a.revoked ? badge('bad', 'revoked') : a.active ? badge('ok', 'active') : badge('', 'idle'),
        [btn(bi('Đá ra', 'Kick'), () => doAct(a, 'kick')),
          a.revoked ? btn(bi('Khôi phục', 'Restore'), () => doAct(a, 'restore')) : btn(bi('Chặn', 'Block'), () => doAct(a, 'revoke'), 'btn-danger')]]),
      { empty: tr('Chưa có máy nào.', 'No machines yet.') }),
    el('p', {}), btn(bi('Đóng', 'Close'), close));
}

function planModal(l, act) {
  const plan = el('select', {}, [...PLAN_KEYS, 'none'].map((p) => el('option', { value: p }, p)));
  plan.value = l.plan;
  const srv = el('input', { type: 'number', min: 0, value: l.srv });
  const ccu = el('input', { type: 'number', min: 0, value: l.ccu });
  const content = el('div', {});
  const close = modal(content);
  content.append(el('h3', {}, ...bi('Đổi gói / giới hạn', 'Change plan / limits')), el('p', { class: 'mono small muted' }, l.id),
    el('div', { class: 'field' }, el('label', {}, ...bi('Gói', 'Plan')), plan),
    el('div', { class: 'row' }, field(['srv'], srv), field(['ccu'], ccu)),
    el('p', { class: 'small muted' }, ...bi('Để trống srv/ccu để dùng mặc định của gói.', 'Leave srv/ccu empty for plan defaults.')),
    el('div', { class: 'actions' },
      btn(bi('Lưu gói', 'Save plan'), () => { act({ action: 'set_plan', plan: plan.value, srv: srv.value, ccu: ccu.value }); close(); }, 'btn-primary'),
      btn(bi('Chỉ đổi giới hạn', 'Limits only'), () => { act({ action: 'set_limits', srv: +srv.value, ccu: +ccu.value }); close(); }),
      btn(bi('Huỷ', 'Cancel'), close)));
}

function createLicenseModal() {
  const f = { email: el('input', { type: 'email', required: true }), plan: el('select', {}, ['indie', 'pro', 'studio', 'enterprise', 'trial'].map((p) => el('option', { value: p }, p))),
    days: el('input', { type: 'number', min: 1, value: 30 }), srv: el('input', { type: 'number', min: 0, placeholder: 'default' }), ccu: el('input', { type: 'number', min: 0, placeholder: 'default' }),
    note: el('input', { maxlength: 200 }) };
  const content = el('div', {});
  const close = modal(content);
  const msg = el('div', { class: 'form-msg' });
  content.append(el('h3', {}, ...bi('Tạo license thủ công', 'Create manual license')),
    el('div', { class: 'field' }, el('label', {}, ...bi('Email người dùng (đã có tài khoản)', 'User email (must exist)')), f.email),
    el('div', { class: 'row' }, field(bi('Gói', 'Plan'), f.plan), field(bi('Số ngày', 'Days'), f.days)),
    el('div', { class: 'row' }, field(['srv'], f.srv), field(['ccu'], f.ccu)),
    el('div', { class: 'field' }, el('label', {}, ...bi('Ghi chú', 'Note')), f.note), msg,
    el('div', { class: 'actions' }, btn(bi('Tạo', 'Create'), async () => {
      const payload = { email: f.email.value.trim(), plan: f.plan.value, days: +f.days.value, note: f.note.value };
      if (f.srv.value !== '') payload.srv = +f.srv.value;
      if (f.ccu.value !== '') payload.ccu = +f.ccu.value;
      const r = await api('POST', '/api/v1/admin/licenses', payload);
      if (!r.ok) { msg.className = 'form-msg err'; msg.textContent = errText(r.data && r.data.error); return; }
      content.replaceChildren(el('h3', {}, ...bi('Đã tạo — key chỉ hiện một lần', 'Created — key shown once')),
        el('div', { class: 'key-box' }, el('code', {}, r.data.key), btn(['Copy'], () => copyText(r.data.key), 'btn-primary')),
        el('p', { class: 'mono small muted' }, `${r.data.license_id} · ${fmtDate(r.data.expires_at)}`), btn(['OK'], close));
      current();
    }, 'btn-primary'), btn(bi('Huỷ', 'Cancel'), close)));
}

async function licenses(q = '') {
  const qi = el('input', { type: 'search', value: q, placeholder: tr('email, license id, project id, key, plan…', 'email, license id, project id, key, plan…') });
  const r = await call('GET', '/api/v1/admin/licenses?q=' + encodeURIComponent(q));
  if (!r.ok) return;
  current = () => licenses(q);
  const now = Date.now() / 1000;
  body.replaceChildren(
    toolbar(el('h2', { class: 'section-title' }, ...bi(`License · ${r.data.licenses.length}`, `Licenses · ${r.data.licenses.length}`)), btn(bi('+ License thủ công', '+ Manual license'), createLicenseModal, 'btn-primary')),
    filters([field(bi('Tìm', 'Search'), qi)], () => licenses(qi.value.trim()), !!q),
    rtable(['ID', 'Email', ['Gói', 'Plan'], 'srv / CCU', ['Đang dùng', 'In use'], ['Hết hạn', 'Expires'], ['Trạng thái', 'Status'], ''],
      r.data.licenses.map((l) => {
        const act = async (payload, confirmMsg) => {
          if (confirmMsg && !confirm(confirmMsg)) return;
          const rr = await call('POST', `/api/v1/admin/licenses/${encodeURIComponent(l.id)}`, payload);
          if (rr.ok) { toast(tr('Đã cập nhật', 'Updated')); current(); }
        };
        return [
          el('span', { class: 'mono small' }, l.id, el('br'), el('span', { class: 'muted' }, '…' + l.key_hint)), l.email, badge('accent', l.plan),
          `${l.srv} / ${fmtNum(l.ccu)}`, String(l.active_servers), fmtDate(l.expires_at),
          badge(l.status === 'revoked' ? 'bad' : l.expires_at <= now ? 'warn' : 'ok', l.status === 'revoked' ? 'revoked' : l.expires_at <= now ? 'expired' : 'active'),
          rowActions(btn(bi('Máy', 'Machines'), () => machinesModal(l.id)),
            btn(bi('Gia hạn', 'Extend'), () => { const d = prompt(tr('Gia hạn thêm bao nhiêu ngày? (số âm để trừ)', 'Extend by how many days? (negative to shorten)'), '30'); if (d && +d) act({ action: 'extend', days: +d }); }),
            btn(bi('Gói', 'Plan'), () => planModal(l, act)),
            l.status === 'revoked' ? btn(bi('Khôi phục', 'Restore'), () => act({ action: 'restore' }))
              : btn(bi('Thu hồi', 'Revoke'), () => act({ action: 'revoke' }, tr('Thu hồi license này? Mọi server sẽ không gia hạn được giấy phép.', 'Revoke this license? Servers will no longer renew their authorization.')), 'btn-danger danger-end')),
        ];
      }), { empty: tr('Không có kết quả.', 'No results.') }));
}

// ================================================================== orders & payments
async function orders(state = { status: '', provider: '', q: '' }) {
  const st = el('select', {}, ['', 'pending', 'paid', 'cancelled', 'refunded'].map((s) => el('option', { value: s }, s || tr('Tất cả', 'All'))));
  const pv = el('select', {}, ['', 'payos', 'sepay', 'lemonsqueezy', 'manual'].map((s) => el('option', { value: s }, s || tr('Tất cả', 'All'))));
  const qi = el('input', { type: 'search', value: state.q, placeholder: tr('mã đơn / email', 'order code / email') });
  st.value = state.status; pv.value = state.provider;
  const qs = new URLSearchParams(state).toString();
  const r = await call('GET', '/api/v1/admin/orders?' + qs);
  if (!r.ok) return;
  current = () => orders(state);
  body.replaceChildren(
    toolbar(el('h2', { class: 'section-title' }, ...bi(`Đơn hàng · ${r.data.orders.length}`, `Orders · ${r.data.orders.length}`))),
    filters([field(bi('Trạng thái', 'Status'), st), field(['Provider'], pv), field(bi('Tìm', 'Search'), qi)], () => orders({ status: st.value, provider: pv.value, q: qi.value.trim() }), !!(state.status || state.provider || state.q)),
    rtable([['Mã', 'Code'], 'Email', ['Gói', 'Plan'], ['Số tiền', 'Amount'], ['Trạng thái', 'Status'], 'Provider', ['Tạo', 'Created'], ['Ghi chú', 'Note'], ''],
      r.data.orders.map((o) => [
        el('a', { class: 'mono', href: `/invoice?code=${o.code}` }, o.code), o.email, `${o.plan} × ${o.months}`, fmtMoney(o.amount, o.currency),
        badge(o.status === 'paid' ? 'ok' : o.status === 'pending' ? 'warn' : o.status === 'refunded' ? 'bad' : '', o.status),
        o.provider || '—', fmtDate(o.created_at, true), o.note || '',
        rowActions(o.status === 'paid' ? btn(bi('Hoàn tiền', 'Refund'), async () => {
          const note = prompt(tr('Lý do / ghi chú hoàn tiền (bắt buộc):', 'Refund reason / note (required):'));
          if (!note) return;
          const shorten = confirm(tr('Trừ lại thời gian license mà đơn này đã cộng?', 'Also remove the license time this order added?'));
          const rr = await call('POST', `/api/v1/admin/orders/${o.code}/refund`, { note, shorten_license: shorten });
          if (rr.ok) { toast(tr('Đã ghi nhận hoàn tiền', 'Refund recorded')); current(); }
        }, 'btn-danger')
          : o.status !== 'refunded' ? btn(bi('Đánh dấu đã trả', 'Mark paid'), async () => {
            if (!confirm(tr(`Đánh dấu đơn ${o.code} đã thanh toán và gia hạn license?`, `Mark order ${o.code} paid and extend the license?`))) return;
            const note = prompt(tr('Ghi chú (tuỳ chọn)', 'Note (optional)'), '') || '';
            const rr = await call('POST', `/api/v1/admin/orders/${o.code}/mark-paid`, { note });
            if (rr.ok) { toast(rr.data.result); current(); }
          }, 'btn-primary') : ''),
      ]), { empty: tr('Không có đơn.', 'No orders.') }));
}

async function payments(provider = '') {
  const pv = el('select', {}, ['', 'payos', 'sepay', 'lemonsqueezy', 'manual'].map((s) => el('option', { value: s }, s || tr('Tất cả', 'All'))));
  pv.value = provider;
  const r = await call('GET', '/api/v1/admin/payments?provider=' + encodeURIComponent(provider));
  if (!r.ok) return;
  current = () => payments(provider);
  body.replaceChildren(
    toolbar(el('h2', { class: 'section-title' }, ...bi('Giao dịch (webhook)', 'Payments (webhooks)'))),
    filters([field(['Provider'], pv)], () => payments(pv.value), !!provider),
    el('p', { class: 'small text-2' }, ...bi('Mọi webhook đã nhận (đã xác thực chữ ký). “unmatched” = không khớp mã đơn → kiểm tra và đánh dấu thủ công.', 'Every verified webhook received. “unmatched” = no order code matched → check and mark paid manually.')),
    rtable(['Event', 'Provider', ['Mã đơn', 'Order'], ['Số tiền', 'Amount'], ['Kết quả', 'Result'], ['Thời gian', 'Time']],
      r.data.payments.map((p) => [el('span', { class: 'mono small' }, p.id), p.provider, p.order_code || '—', p.currency ? fmtMoney(p.amount, p.currency) : String(p.amount),
        badge(p.result === 'applied' ? 'ok' : p.result === 'unmatched' || p.result === 'underpaid' ? 'warn' : '', p.result), fmtDate(p.created_at, true)]),
      { empty: tr('Chưa có giao dịch.', 'No payments yet.') }));
}

// ================================================================== plans editor
async function plansTab() {
  const r = await call('GET', '/api/v1/admin/plans');
  if (!r.ok) return;
  current = plansTab;
  const inputs = {};
  const previews = {};
  const form = el('form', { id: 'pricing-editor', class: 'pricing-editor', novalidate: true });
  const status = el('p', { id: 'pricing-edit-status', class: 'small text-2', role: 'status' });
  const message = el('p', { class: 'form-msg', role: 'status' });
  let saving = false;
  const FIELDS = [
    ['srv', ['Server', 'Servers'], 'srv', 1],
    ['ccu', ['CCU', 'CCU'], 'ccu', 1],
    ['vnd', ['Giá VND', 'Price VND'], tr('đ/th', 'VND/mo'), 1],
    ['usd', ['Giá USD', 'Price USD'], tr('$/th', 'USD/mo'), 0.01],
    ['days', ['Số ngày dùng thử', 'Trial days'], tr('ngày', 'days'), 1],
  ];
  const changes = () => {
    const plans = {};
    for (const [k, fs] of Object.entries(inputs)) for (const [f, input] of Object.entries(fs)) {
      const value = input.type === 'checkbox' ? input.checked : input.value === '' ? null : Number(input.value);
      if (value !== (r.data.plans[k] || {})[f]) (plans[k] ||= {})[f] = value;
    }
    return plans;
  };
  const update = () => {
    const n = Object.values(changes()).reduce((total, fs) => total + Object.keys(fs).length, 0);
    status.textContent = n ? tr(`${n} thay đổi chưa lưu`, `${n} unsaved changes`) : tr('Bảng giá đã đồng bộ.', 'Pricing is up to date.');
    save.disabled = saving || !n;
    for (const [k, preview] of Object.entries(previews)) {
      const p = { ...r.data.plans[k] };
      for (const f of ['vnd', 'usd']) if (inputs[k]?.[f]) p[f] = inputs[k][f].value === '' ? null : Number(inputs[k][f].value);
      const vnd = planAmount(p, 'VND'), usd = planAmount(p, 'USD');
      preview.replaceChildren(el('b', {}, vnd === null ? '—' : fmtMoney(vnd, 'VND')), el('span', { class: 'text-2 small' }, usd === null ? '—' : `${fmtMoney(usd, 'USD')} / ${tr('tháng', 'month')}`),
        el('span', { class: 'small muted' }, ...bi(vnd === null || usd === null ? 'Chưa có giá hợp lệ' : `Thanh toán năm: ${fmtMoney(vnd * 10, 'VND')} / ${fmtMoney(usd * 10, 'USD')}`, vnd === null || usd === null ? 'Enter a valid price' : `Yearly total: ${fmtMoney(vnd * 10, 'VND')} / ${fmtMoney(usd * 10, 'USD')}`)));
    }
  };
  const card = (k) => {
    const p = r.data.plans[k] || {};
    const grid = el('div', { class: 'form-grid' });
    for (const [f, label, unit, step] of FIELDS) {
      const id = `pl-${k}-${f}`;
      const applies = f !== 'days' || k === 'trial';
      if (!applies) continue; // trial length only exists on the trial plan
      if (['dev', 'trial'].includes(k) && ['vnd', 'usd'].includes(f)) continue;
      const input = el('input', { id, type: 'number', inputmode: f === 'usd' ? 'decimal' : 'numeric', min: 0, max: f === 'usd' ? 1e6 : 1e9, step, value: p[f] ?? '', required: true, on: { input: update } });
      if (applies) (inputs[k] = inputs[k] || {})[f] = input;
      grid.append(el('label', { for: id }, ...bi(label[0], label[1])), el('div', { class: 'input-unit' }, input, el('span', { class: 'unit' }, unit)));
    }
    const free = ['dev', 'trial'].includes(k);
    const preview = el('div', { class: 'admin-plan-price', 'data-preview-plan': k });
    if (free) preview.append(el('b', {}, ...bi('Miễn phí', 'Free')), el('span', { class: 'small text-2' }, ...bi(k === 'trial' ? 'Tự tạo khi xác nhận email' : 'Không cần license key', k === 'trial' ? 'Created after email verification' : 'No license key required')));
    else previews[k] = preview;
    let availability = null;
    if (['indie', 'pro', 'studio'].includes(k)) {
      const toggle = el('input', { id: `pl-${k}-buyable`, type: 'checkbox', class: 'chk', checked: p.buyable, on: { change: update } });
      inputs[k].buyable = toggle;
      availability = el('label', { class: 'plan-availability', for: toggle.id }, toggle, ...bi('Cho phép mua gói', 'Available for purchase'));
    }
    return el('section', { class: 'card admin-plan-card' }, el('h3', {}, k[0].toUpperCase() + k.slice(1), el('span', { class: 'badge ' + (free ? '' : p.buyable ? 'ok' : '') }, ...bi(free ? 'miễn phí' : p.contact ? 'liên hệ' : p.buyable ? 'đang bán' : 'tạm dừng', free ? 'free' : p.contact ? 'contact' : p.buyable ? 'on sale' : 'paused'))), preview, grid, availability);
  };
  const save = el('button', { id: 'save-pricing', class: 'btn btn-primary', type: 'submit', disabled: true }, ...bi('Lưu thay đổi', 'Save changes'));
  form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (saving) return;
        if (!form.reportValidity()) { message.className = 'form-msg err'; message.textContent = tr('Điền đầy đủ giá trị hợp lệ trước khi lưu.', 'Complete all fields with valid values before saving.'); return; }
        const plans = changes();
        // what changed (shown after saving)
        const LBL = Object.fromEntries(FIELDS.map(([f, l]) => [f, tr(l[0], l[1])]));
        LBL.buyable = tr('Mở bán', 'Availability');
        const describe = (f, v) => f === 'buyable' ? (v ? tr('Bật', 'Enabled') : tr('Tắt', 'Disabled')) : v === undefined ? '—' : fmtNum(v);
        const diff = [];
        for (const [k, fs] of Object.entries(plans)) for (const [f, v] of Object.entries(fs)) {
          const old = (r.data.plans[k] || {})[f];
          if (old !== v) diff.push(`${k} · ${LBL[f]}: ${describe(f, old)} → ${describe(f, v)}`);
        }
        if (!Object.keys(plans).length) { toast(tr('Không có thay đổi', 'No changes')); return; }
        saving = true; update();
        const rr = await call('POST', '/api/v1/admin/plans', { plans });
        saving = false; update();
        if (!rr.ok) return;
        await plansTab();
        const content = el('div', {},
          el('h3', {}, ...bi('Đã lưu bảng giá', 'Pricing saved')),
          el('p', { class: 'small text-2' }, ...bi('Áp dụng ngay cho trang Bảng giá, trang chủ, đăng ký, thanh toán và license mới.', 'Applies right away to the pricing page, homepage, sign-up, checkout and new licenses.')),
          el('ul', { class: 'change-list' }, diff.map((x) => el('li', { class: 'mono small' }, x))),
          el('div', { class: 'page-actions' }, el('a', { class: 'btn btn-primary', href: '/pricing', target: '_blank', rel: 'noopener' }, ...bi('Xem trang Bảng giá ↗', 'Preview pricing page ↗')),
            el('button', { class: 'btn', type: 'button', on: { click: () => close() } }, 'OK')));
        const close = modal(content);
  });
  form.append(el('div', { class: 'plan-cards' }, ['indie', 'pro', 'studio', 'dev', 'trial', 'enterprise'].map(card)),
    el('div', { class: 'pricing-save-bar' }, el('div', {}, status, message), el('div', { class: 'page-actions' }, save,
      btn(bi('Khôi phục mặc định', 'Reset to defaults'), async () => {
        if (saving) return;
        if (!confirm(tr('Xoá mọi chỉnh sửa và quay về giá mặc định?', 'Drop all edits and return to defaults?'))) return;
        saving = true; update();
        const rr = await call('POST', '/api/v1/admin/plans', { reset: true });
        saving = false; update();
        if (rr.ok) plansTab();
      }))));
  body.replaceChildren(
    el('div', { class: 'pricing-editor-head' }, toolbar(el('div', {}, el('div', { class: 'eyebrow' }, ...bi('Cấu hình kinh doanh', 'Business settings')), el('h2', {}, ...bi('Bảng giá & giới hạn', 'Pricing & limits'))), el('a', { class: 'btn btn-sm', href: '/pricing', target: '_blank', rel: 'noopener' }, ...bi('Xem bảng giá ↗', 'Preview pricing ↗'))),
      el('p', { class: 'text-2 small' }, ...bi('Xem trước giá theo tháng và tổng thanh toán năm. Thay đổi áp dụng cho đơn hàng và license tạo hoặc gia hạn sau khi lưu; license đang chạy giữ giới hạn hiện tại.', 'Preview monthly prices and yearly totals. Saved changes apply to new orders and licenses created or renewed afterwards; running licenses keep their current limits.'))),
    form,
    el('p', { class: 'small muted' }, r.data.updated_at ? `${tr('Cập nhật', 'Updated')}: ${fmtDate(r.data.updated_at, true)}` : tr('Đang dùng mặc định.', 'Using defaults.')));
  update();
}

// ================================================================== site info
const SITE_LABELS = {
  contact_email: ['Email liên hệ (bán hàng / hoá đơn)', 'Contact email (sales / invoices)', 'email'],
  support_url: ['Link hỗ trợ (https://…)', 'Support link (https://…)', 'url'],
  seller_name: ['Tên người bán trên hoá đơn', 'Invoice seller name', 'text'],
  seller_address: ['Địa chỉ', 'Address', 'text'],
  seller_tax_id: ['Mã số thuế', 'Tax ID', 'text'],
  seller_phone: ['Điện thoại', 'Phone', 'tel'],
  seller_website: ['Website (https://…)', 'Website (https://…)', 'url'],
};
async function siteTab() {
  const r = await call('GET', '/api/v1/admin/settings/site');
  if (!r.ok) return;
  current = siteTab;
  const inputs = {};
  const srcBadge = (x) => (x.source === 'db' ? badge('accent', 'DB') : x.source === 'env' ? badge('', 'env') : '');
  const grid = el('div', { class: 'site-grid' }, Object.entries(SITE_LABELS).map(([f, [vi, en, type]]) => {
    const x = r.data.fields[f];
    const id = `site-${f}`;
    const i = el('input', { id, type, value: x.value || '', maxlength: 300, autocomplete: 'off' });
    inputs[f] = i;
    return el('div', { class: 'field' }, el('label', { for: id }, ...bi(vi, en), ' ', srcBadge(x)), i);
  }));
  body.replaceChildren(
    toolbar(el('h2', { class: 'section-title' }, ...bi('Thông tin website', 'Site information'))),
    el('p', { class: 'small text-2' }, ...bi('Hiển thị trên trang Bảng giá (liên hệ Enterprise), hoá đơn và email. Để trống một ô để dùng lại giá trị mặc định từ môi trường ("env").', 'Shown on the pricing page (Enterprise contact), invoices and emails. Clear a field to fall back to the environment default ("env").')),
    el('div', { class: 'card' }, grid,
      el('div', { class: 'page-actions' }, btn(bi('Lưu thông tin', 'Save'), async () => {
        const fields = {};
        for (const [f, i] of Object.entries(inputs)) {
          const v = i.value.trim(), x = r.data.fields[f];
          if (v === (x.value || '')) continue;
          fields[f] = v === '' ? null : v;
        }
        if (!Object.keys(fields).length) return toast(tr('Không có thay đổi', 'No changes'));
        const rr = await call('POST', '/api/v1/admin/settings/site', { fields });
        if (rr.ok) { toast(tr(`Đã lưu: ${rr.data.changed.join(', ')}`, `Saved: ${rr.data.changed.join(', ')}`)); siteTab(); }
      }, 'btn-primary'), el('a', { class: 'btn', href: '/pricing#enterprise', target: '_blank', rel: 'noopener' }, ...bi('Xem trang Bảng giá ↗', 'Preview pricing ↗')))),
    el('p', { class: 'small muted' }, r.data.updated_at ? `${tr('Cập nhật', 'Updated')}: ${fmtDate(r.data.updated_at, true)} · ${r.data.updated_by}` : tr('Đang dùng giá trị từ môi trường.', 'Using environment values.')));
}

// ================================================================== payment settings
const PAY_TITLES = {
  bank: ['Chuyển khoản VietQR', 'VietQR bank transfer'], payos: ['PayOS', 'PayOS'],
  sepay: ['SePay (tự xác nhận chuyển khoản)', 'SePay (auto-confirm transfers)'], lemon: ['Lemon Squeezy (thẻ quốc tế, USD)', 'Lemon Squeezy (cards, USD)'],
};
const CHECK_LABELS = {
  bank_id: ['Mã ngân hàng hợp lệ', 'Valid bank code'], account: ['Số tài khoản hợp lệ', 'Valid account number'], account_name: ['Có tên chủ tài khoản', 'Account name set'],
  qr: ['Tạo được mã VietQR', 'VietQR renders'], client_id: ['Client ID đúng định dạng', 'Client ID format'], api_key: ['API key đúng định dạng', 'API key format'],
  checksum_key: ['Checksum key đúng định dạng', 'Checksum key format'], signature: ['Ký thử thành công', 'Test signature OK'], bank: ['Đã cấu hình tài khoản nhận', 'Receiving bank account set'],
  checkout_urls: ['Link checkout hợp lệ (https)', 'Checkout links valid (https)'], webhook_secret: ['Đã có webhook secret', 'Webhook secret set'], enabled: ['Đang bật', 'Enabled'],
};
async function paymentTab() {
  const r = await call('GET', '/api/v1/admin/settings/payment');
  if (!r.ok) return;
  current = paymentTab;
  const S = r.data.settings;
  const edits = {};
  const put = (m, f, v) => { (edits[m] = edits[m] || {})[f] = v; };
  const srcBadge = (x) => (x.source === 'db' ? badge('accent', 'DB') : x.source === 'env' ? badge('', 'env') : '');
  const fieldRow = (id, label, input, extra) => [el('label', { for: id }, ...bi(label[0], label[1])), el('div', { class: 'ps-field' }, input, extra || '')];
  const textInput = (m, f, attrs = {}) => {
    const x = S[m][f]; const id = `ps-${m}-${f}`;
    const i = el('input', { id, type: 'text', value: x.value || '', autocomplete: 'off', spellcheck: 'false', ...attrs });
    i.addEventListener('input', () => put(m, f, i.value.trim() === '' ? null : i.value.trim()));
    return [id, i, srcBadge(x)];
  };
  const secretInput = (m, f) => {
    const x = S[m][f]; const id = `ps-${m}-${f}`;
    const box = el('div', { class: 'ps-field' });
    const edit = () => {
      const i = el('input', { id, type: 'password', autocomplete: 'new-password', spellcheck: 'false', placeholder: tr('Dán giá trị mới', 'Paste new value') });
      i.addEventListener('input', () => put(m, f, i.value.trim() || undefined));
      box.replaceChildren(i, x.set ? btn(bi('Huỷ', 'Cancel'), () => { delete (edits[m] || {})[f]; show(); }) : '');
      i.focus();
    };
    const show = () => box.replaceChildren(
      x.set ? el('span', { class: 'mono small' }, ...bi('đã cấu hình ', 'configured '), x.hint) : el('span', { class: 'muted small' }, ...bi('chưa cấu hình', 'not set')),
      srcBadge(x), btn(bi('Thay đổi', 'Change'), edit),
      x.source === 'db' ? btn(bi('Xoá', 'Clear'), () => { put(m, f, null); box.replaceChildren(el('span', { class: 'muted small' }, ...bi('sẽ xoá khi lưu', 'cleared on save'))); }) : '');
    if (x.set) show(); else edit();
    return [id, box];
  };
  const enabledToggle = (m) => {
    const id = `ps-${m}-enabled`;
    const cb = el('input', { id, type: 'checkbox', checked: S[m].enabled.value ? true : null });
    cb.addEventListener('change', () => put(m, 'enabled', cb.checked));
    return el('label', { class: 'row-inline small', for: id }, cb, ...bi('Bật phương thức này', 'Enable this method'));
  };
  const hook = (m) => el('div', { class: 'key-box' }, el('code', {}, r.data.webhooks[m]), btn(['Copy'], () => copyText(r.data.webhooks[m])));
  const result = (m) => {
    const out = el('div', { class: 'small' });
    const run = btn(bi('Kiểm tra', 'Test'), async () => {
      const t = await call('POST', '/api/v1/admin/settings/payment/test', { method: m });
      if (!t.ok) return;
      out.replaceChildren(
        el('ul', { class: 'checks' }, t.data.checks.map((ch) => el('li', {}, badge(ch.ok ? 'ok' : 'warn', ch.ok ? '✓' : '!'), ' ', ...bi(...(CHECK_LABELS[ch.id] || [ch.id, ch.id]))))),
        t.data.qr_url ? el('img', { class: 'qr', src: t.data.qr_url, alt: 'VietQR', width: 280, height: 280, loading: 'lazy' }) : '',
        t.data.header ? el('p', {}, ...bi('SePay gửi header: ', 'SePay sends header: '), el('code', {}, t.data.header)) : '',
        t.data.missing && t.data.missing.length ? el('p', { class: 'muted' }, ...bi('Chưa có link cho gói: ', 'No link for plans: '), t.data.missing.join(', ')) : '');
    });
    return [run, out];
  };
  const card = (m, rows, after = []) => {
    const grid = el('div', { class: 'form-grid' });
    for (const row of rows) grid.append(...row);
    const [run, out] = result(m);
    return el('div', { class: 'card', id: `pay-${m}` },
      el('h3', {}, ...bi(PAY_TITLES[m][0], PAY_TITLES[m][1]), ' ', S[m].ready ? badge('ok', ...bi('sẵn sàng', 'ready')) : badge('warn', ...bi('chưa sẵn sàng', 'not ready'))),
      enabledToggle(m), grid, ...after, el('div', { class: 'page-actions' }, run), out);
  };

  // bank (+ live VietQR preview)
  const bankSel = el('select', { id: 'ps-bank-bank_id' }, el('option', { value: '' }, '—'),
    r.data.banks.map((b) => el('option', { value: b.code, selected: b.code === S.bank.bank_id.value ? true : null }, `${b.name} (${b.code})`)));
  if (S.bank.bank_id.value && !r.data.banks.some((b) => b.code === S.bank.bank_id.value)) bankSel.append(el('option', { value: S.bank.bank_id.value, selected: true }, S.bank.bank_id.value));
  const [accId, acc] = textInput('bank', 'account', { inputmode: 'numeric', maxlength: 30 });
  const [nameId, nm] = textInput('bank', 'account_name', { maxlength: 80 });
  const preview = el('img', { class: 'qr', alt: tr('Xem trước VietQR', 'VietQR preview'), width: 280, height: 280 });
  const previewNote = el('p', { class: 'small muted' });
  const refresh = () => {
    const b = bankSel.value, a = acc.value.trim();
    if (!b || !/^[0-9A-Za-z]{4,30}$/.test(a)) { preview.classList.add('hidden'); previewNote.textContent = tr('Chọn ngân hàng và nhập số tài khoản để xem trước mã QR.', 'Pick a bank and enter the account number to preview the QR.'); return; }
    const q = new URLSearchParams({ amount: '10000', addInfo: 'PEEROVA 12345678' });
    if (nm.value.trim()) q.set('accountName', nm.value.trim());
    preview.src = `https://img.vietqr.io/image/${encodeURIComponent(b)}-${encodeURIComponent(a)}-compact2.png?${q.toString().replace(/\+/g, '%20')}`;
    preview.classList.remove('hidden');
    previewNote.textContent = tr('Xem trước: chuyển thử 10.000đ, nội dung "PEEROVA 12345678".', 'Preview: test transfer of 10,000đ, memo "PEEROVA 12345678".');
  };
  bankSel.addEventListener('change', () => { put('bank', 'bank_id', bankSel.value || null); refresh(); });
  acc.addEventListener('input', refresh); nm.addEventListener('input', refresh);
  refresh();
  const bankCard = card('bank', [
    fieldRow('ps-bank-bank_id', ['Ngân hàng', 'Bank'], bankSel, srcBadge(S.bank.bank_id)),
    fieldRow(accId, ['Số tài khoản', 'Account no.'], acc, srcBadge(S.bank.account)),
    fieldRow(nameId, ['Tên chủ TK', 'Account name'], nm, srcBadge(S.bank.account_name)),
  ], [preview, previewNote]);

  const [cid, ci, cb] = textInput('payos', 'client_id', { maxlength: 100 });
  const [k1, s1] = secretInput('payos', 'api_key');
  const [k2, s2] = secretInput('payos', 'checksum_key');
  const payosCard = card('payos', [fieldRow(cid, ['Client ID', 'Client ID'], ci, cb), [el('label', { for: k1 }, 'API key'), s1], [el('label', { for: k2 }, 'Checksum key'), s2]],
    [el('p', { class: 'small text-2' }, ...bi('Webhook URL (dán vào PayOS → Kênh thanh toán → Webhook):', 'Webhook URL (paste into PayOS → Payment channel → Webhook):')), hook('payos')]);

  const [k3, s3] = secretInput('sepay', 'api_key');
  const sepayCard = card('sepay', [[el('label', { for: k3 }, 'API key'), s3]],
    [el('p', { class: 'small text-2' }, ...bi('Trong SePay → Webhooks: URL bên dưới, kiểu chứng thực "API Key", header ', 'In SePay → Webhooks: the URL below, auth type "API Key", header '), el('code', {}, 'Authorization: Apikey <API key>'), '.'), hook('sepay')]);

  const [luId, lu, lb] = textInput('lemon', 'checkout_url', { type: 'url', placeholder: 'https://…lemonsqueezy.com/buy/…' });
  const [k4, s4] = secretInput('lemon', 'webhook_secret');
  const map = { ...(S.lemon.checkouts.value || {}) };
  const mapRows = ['indie', 'pro', 'studio'].map((p) => el('div', { class: 'form-grid' }, ['', ':1', ':3', ':6', ':12'].map((suf) => {
    const k = p + suf; const id = `ps-lemon-${p}${suf.replace(':', '-')}`;
    const i = el('input', { id, type: 'url', value: map[k] || '', placeholder: suf ? tr('(dùng link của gói)', '(use plan link)') : tr('(dùng link mặc định)', '(use default link)') });
    i.addEventListener('input', () => { if (i.value.trim()) map[k] = i.value.trim(); else delete map[k]; put('lemon', 'checkouts', Object.keys(map).length ? { ...map } : null); });
    return [el('label', { for: id }, suf ? `${p} · ${suf.slice(1)} ${tr('tháng', 'mo')}` : `${p}`), i];
  }).flat()));
  const lemonCard = card('lemon', [fieldRow(luId, ['Link mặc định', 'Default link'], lu, lb), [el('label', { for: k4 }, 'Webhook secret'), s4]],
    [el('details', {}, el('summary', {}, ...bi('Link checkout theo gói / kỳ hạn', 'Checkout links per plan / term'), ' ', srcBadge(S.lemon.checkouts)), ...mapRows),
      el('p', { class: 'small text-2' }, ...bi('Webhook URL (Lemon Squeezy → Settings → Webhooks, sự kiện order_created):', 'Webhook URL (Lemon Squeezy → Settings → Webhooks, event order_created):')), hook('lemon')]);

  body.replaceChildren(
    el('p', { class: 'text-2 small' }, ...bi('Cấu hình lưu trong DB và được ưu tiên hơn biến môi trường (nhãn "env" = đang dùng giá trị mặc định từ môi trường). Khoá bí mật được mã hoá và không bao giờ hiển thị lại. Mỗi thay đổi được ghi nhật ký và gửi email cảnh báo cho quản trị viên.',
      'Settings are stored in the DB and take priority over environment variables ("env" = using the environment default). Secrets are encrypted and never shown again. Every change is audit-logged and emailed to admins.')),
    el('div', { class: 'grid dash-section' }, bankCard, payosCard),
    el('div', { class: 'grid dash-section' }, sepayCard, lemonCard),
    el('div', { class: 'page-actions' }, btn(bi('Lưu cấu hình thanh toán', 'Save payment settings'), async () => {
      const settings = {};
      for (const [m, fs] of Object.entries(edits)) for (const [f, v] of Object.entries(fs)) if (v !== undefined) (settings[m] = settings[m] || {})[f] = v;
      if (!Object.keys(settings).length) return toast(tr('Không có thay đổi', 'No changes'));
      const rr = await call('POST', '/api/v1/admin/settings/payment', { settings });
      if (rr.ok) { toast(tr('Đã lưu cấu hình thanh toán', 'Payment settings saved')); paymentTab(); }
    }, 'btn-primary')),
    el('p', { class: 'small muted' }, r.data.updated_at ? `${tr('Cập nhật', 'Updated')}: ${fmtDate(r.data.updated_at, true)} · ${r.data.updated_by}` : tr('Đang dùng biến môi trường.', 'Using environment variables.')));
}

// ================================================================== audit
async function audit(q = '') {
  const qi = el('input', { type: 'search', value: q, placeholder: 'action / actor / target' });
  const r = await call('GET', '/api/v1/admin/audit?q=' + encodeURIComponent(q));
  if (!r.ok) return;
  current = () => audit(q);
  body.replaceChildren(toolbar(el('h2', { class: 'section-title' }, ...bi('Nhật ký thao tác', 'Audit log'))),
    filters([field(bi('Tìm', 'Search'), qi)], () => audit(qi.value.trim()), !!q),
    rtable([['Thời gian', 'Time'], 'Actor', 'Action', 'Target', 'Detail'],
      r.data.entries.map((e) => [fmtDate(e.ts, true), e.actor, badge('', e.action), el('span', { class: 'mono small' }, e.target), el('span', { class: 'mono small' }, (e.detail || '').slice(0, 200))]),
      { empty: '—' }));
}

// ================================================================== shell
const TABS = [
  { id: 'overview', label: ['Tổng quan', 'Overview'], fn: overview },
  { id: 'users', label: ['Người dùng', 'Users'], fn: () => users() },
  { id: 'licenses', label: ['License', 'Licenses'], fn: () => licenses() },
  { id: 'orders', label: ['Đơn hàng', 'Orders'], fn: () => orders() },
  { id: 'payments', label: ['Giao dịch', 'Payments'], fn: () => payments() },
  { id: 'plans', label: ['Bảng giá', 'Pricing'], fn: () => plansTab() },
  { id: 'payment', label: ['Cấu hình thanh toán', 'Payment settings'], fn: () => paymentTab() },
  { id: 'site', label: ['Thông tin website', 'Site info'], fn: () => siteTab() },
  { id: 'audit', label: ['Nhật ký', 'Audit log'], fn: () => audit() },
];
let shell = null;
const goTab = (id) => shell.select(id);

(async () => {
  const r = await api('GET', '/api/v1/me');
  if (r.status === 401) { location.href = '/login?next=/admin'; return; }
  if (!r.ok || !r.data.user.is_admin) { app.replaceChildren(el('div', { class: 'empty' }, ...bi('Bạn không có quyền quản trị.', 'You are not an admin.'))); return; }
  if (!r.data.user.twofa) {
    app.replaceChildren(el('div', { class: 'card notice' },
      el('h2', {}, ...bi('Bật xác thực 2 lớp để vào trang quản trị', 'Enable two-factor authentication to use Admin')),
      el('p', { class: 'text-2' }, ...bi('Vì lý do bảo mật, tài khoản quản trị phải bật 2FA. Thiết lập mất khoảng một phút.', 'For security, admin accounts must use 2FA. Setup takes about a minute.')),
      el('a', { class: 'btn btn-primary', href: '/dashboard#profile' }, ...bi('Thiết lập 2FA', 'Set up 2FA'))));
    return;
  }
  me = r.data.user;
  shell = tabShell(TABS, (id) => {
    body.replaceChildren(el('div', { class: 'admin-load-state', role: 'status' }, ...bi('Đang tải dữ liệu…', 'Loading data…')));
    const t = TABS.find((x) => x.id === id); current = t.fn;
    Promise.resolve(t.fn()).catch(() => body.replaceChildren(el('div', { class: 'admin-load-state', role: 'alert' },
      el('p', {}, ...bi('Chưa tải được dữ liệu. Vui lòng thử lại.', 'Could not load data. Please retry.')),
      btn(bi('Thử lại', 'Retry'), () => current(), 'btn-primary'))));
  }, 'Admin');
  body = shell.body;
  app.replaceChildren(pageHead('Quản trị', 'Admin', me.email, [el('a', { class: 'btn btn-sm', href: '/dashboard' }, ...bi('Bảng điều khiển', 'Dashboard'))]), shell.node);
  shell.select(shell.active);
})();
document.addEventListener('langchange', () => current());
