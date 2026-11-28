import { $, el, bi, tr, api, errText, initChrome, renameProjectDialog, deleteProjectDialog, fmtDate, fmtMoney, fmtNum, toast, copyText, modal, rtable, tabShell, pageHead, loadPlans } from './common.js?v=20261128-free1';
import { lineChart, stackedBars, dataTable, sparkline } from './charts.js';
import { qrSvg } from './qr.js';
import { adminEntry } from './adminlink.js';

initChrome();
const app = $('#app');
let state = null;

const PLAN_NAMES = { indie: 'Indie', pro: 'Pro', studio: 'Studio', enterprise: 'Enterprise', dev: 'Dev', none: '—' };
const planName = (plan) => plan === 'trial' ? tr('Gói cũ', 'Legacy') : PLAN_NAMES[plan] || plan;
const licenseExpiry = (value) => value >= 253402300799 ? tr('Không giới hạn thời gian', 'No expiry') : fmtDate(value);

function licenseStatus(l, now) {
  if (l.status === 'revoked') return ['bad', bi('Đã thu hồi', 'Revoked')];
  if (l.plan === 'none') return ['warn', bi('Chưa kích hoạt', 'Not activated')];
  if (l.expires_at <= now) return ['bad', bi('Hết hạn', 'Expired')];
  if (l.expires_at - now < 3 * 86400) return ['warn', bi('Sắp hết hạn', 'Expiring soon')];
  return ['ok', bi('Đang hoạt động', 'Active')];
}

function keyBox(key, licenseId) {
  return el('div', { class: 'notice' },
    el('h3', {}, ...bi('🔑 License key của bạn — chỉ hiện MỘT lần', '🔑 Your license key — shown ONCE')),
    el('p', { class: 'small text-2' }, ...bi('Chúng tôi chỉ lưu bản băm SHA-256. Hãy copy và cất ở nơi an toàn (biến môi trường, secret manager). Mất key thì bấm “Tạo key mới”.',
      'We only store its SHA-256 hash. Copy it somewhere safe (env var, secret manager). Lost it? Use “Regenerate key”.')),
    el('div', { class: 'key-box' }, el('code', {}, key), el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => copyText(key) } }, ...bi('Copy', 'Copy'))),
    el('p', { class: 'small muted' }, `peerova server --port 47000 --license ${key} --expose tcp:443`),
    licenseId ? el('p', { class: 'small muted mono' }, licenseId) : null);
}

async function regenerate(l) {
  if (!confirm(tr('Tạo key mới? Key cũ sẽ ngừng hoạt động ngay (server đang chạy vẫn hoạt động tới khi giấy phép hiện tại hết hạn).',
    'Regenerate key? The old key stops working immediately (running servers keep working until their current authorization expires).'))) return;
  const r = await api('POST', `/api/v1/licenses/${encodeURIComponent(l.id)}/regenerate`);
  if (!r.ok) return toast(errText(r.data && r.data.error));
  const holder = $(`#newkey-${l.id}`);
  holder.replaceChildren(keyBox(r.data.key));
  holder.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function toggleActivations(l, holder) {
  if (holder.childElementCount) { holder.replaceChildren(); return; }
  const r = await api('GET', `/api/v1/licenses/${encodeURIComponent(l.id)}/activations`);
  if (!r.ok) return toast(errText(r.data && r.data.error));
  const acts = r.data.activations;
  if (!acts.length) { holder.replaceChildren(el('div', { class: 'empty small' }, ...bi('Chưa có server nào dùng key này.', 'No server has used this key yet.'))); return; }
  holder.replaceChildren(rtable(['Machine ID', 'Host', ['Phiên bản', 'Version'], 'IP', ['Lần cuối', 'Last seen'], 'CCU', ['Trạng thái', 'Status'], ''],
    acts.map((a) => [
      el('span', { class: 'mono small', title: a.mid }, a.mid.slice(0, 12) + '…'),
      a.hostname || '—', a.version || '—', el('span', { class: 'mono small' }, a.ip || '—'),
      fmtDate(a.last_seen, true), fmtNum(a.ccu),
      a.revoked ? el('span', { class: 'badge bad' }, ...bi('Thu hồi', 'Revoked')) : a.active ? el('span', { class: 'badge ok' }, ...bi('Đang dùng', 'Active')) : el('span', { class: 'badge' }, ...bi('Không hoạt động', 'Idle')),
      el('button', { class: 'btn btn-sm ' + (a.revoked ? '' : 'btn-danger'), type: 'button', on: { click: async () => {
        if (!a.revoked && !confirm(tr('Thu hồi máy này? Nó sẽ không kết nối được nữa và slot được giải phóng.', 'Revoke this machine? It can no longer connect and its slot is freed.'))) return;
        const rr = await api('POST', `/api/v1/activations/${a.id}/${a.revoked ? 'restore' : 'revoke'}`);
        if (!rr.ok) return toast(errText(rr.data && rr.data.error));
        holder.replaceChildren(); await toggleActivations(l, holder); load(false);
      } } }, ...(a.revoked ? bi('Cho phép lại', 'Allow again') : bi('Thu hồi', 'Revoke'))),
    ])));
}

function licenseBlock(l, now) {
  const [cls, label] = licenseStatus(l, now);
  const acts = el('div', {});
  return el('div', { class: 'lic' },
    el('div', { class: 'lic-top' },
      el('div', {}, el('span', { class: 'badge accent' }, planName(l.plan)), ' ', el('span', { class: `badge ${cls}` }, ...label),
        el('div', { class: 'mono small muted' }, `PVA-•••••-•••••-•••••-${l.key_hint}`)),
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => toggleActivations(l, acts) } }, ...bi('Server', 'Servers')),
        el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => regenerate(l) } }, ...bi('Tạo key mới', 'Regenerate key')),
        el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => upgradeModal(l) } }, ...bi('Chọn gói miễn phí', 'Choose free plan')))),
    el('div', { class: 'kv' },
      el('div', {}, el('b', {}, ...bi('Hết hạn', 'Expires')), el('span', {}, l.plan === 'none' ? '—' : licenseExpiry(l.expires_at))),
      el('div', {}, el('b', {}, ...bi('Server đang dùng', 'Servers in use')), el('span', {}, `${l.active_servers} / ${l.srv}`)),
      el('div', {}, el('b', {}, 'CCU / server'), el('span', {}, fmtNum(l.ccu))),
      el('div', {}, el('b', {}, 'License ID'), el('span', { class: 'mono small' }, l.id))),
    el('div', { id: `newkey-${l.id}` }),
    acts);
}

// ------------------------------------------------------------------ free activation
async function upgradeModal(l, preset = {}) {
  const content = el('div', {}, el('p', { role: 'status' }, ...bi('Đang tải các gói…', 'Loading plans…')));
  const close = modal(content);
  const config = await loadPlans();
  if (!document.body.contains(content)) return;
  const plans = config && config.plans;
  const available = ['dev', 'indie', 'pro', 'studio', 'enterprise'].filter((k) => plans && plans[k] && (k === 'dev' || plans[k].buyable !== false));
  if (!available.length) {
    content.replaceChildren(el('h3', {}, ...bi('Chưa tải được các gói', 'Plans unavailable')),
      el('p', { class: 'form-msg err', role: 'alert' }, ...bi('Vui lòng tải lại trước khi kích hoạt.', 'Please reload plans before activating.')),
      el('div', { class: 'actions' }, el('button', { class: 'btn btn-primary', type: 'button', on: { click: () => { close(); upgradeModal(l, preset); } } }, ...bi('Thử lại', 'Retry')),
        el('button', { class: 'btn', type: 'button', on: { click: close } }, ...bi('Đóng', 'Close'))));
    return;
  }
  const planSel = el('select', { id: 'up-plan' }, available.map((k) => el('option', { value: k }, `${PLAN_NAMES[k]} — ${plans[k].srv} server · ${fmtNum(plans[k].ccu)} CCU`)));
  if (available.includes(preset.plan)) planSel.value = preset.plan;
  else if (available.includes(l.plan)) planSel.value = l.plan;
  const msg = el('div', { class: 'form-msg', role: 'alert' });
  let busy = false;
  const valid = () => available.includes(planSel.value);
  const update = () => { go.disabled = busy || !valid(); };
  const go = el('button', { class: 'btn btn-primary', type: 'button', on: { click: async () => {
    if (busy || !valid()) return;
    busy = true; update(); msg.textContent = '';
    const r = await api('POST', '/api/v1/orders', { license_id: l.id, plan: planSel.value, months: 1, currency: 'VND' });
    busy = false; update();
    if (!r.ok || !(r.data && (r.data.activated === true || r.data.free === true || (r.data.order?.status === 'paid' && r.data.order?.amount === 0)))) {
      msg.className = 'form-msg err';
      msg.textContent = !r.ok ? errText(r.data && r.data.error) : tr('Chưa xác nhận được kích hoạt. Vui lòng thử lại.', 'Activation could not be confirmed. Please retry.');
      return;
    }
    close();
    toast(tr('Đã kích hoạt gói miễn phí, không giới hạn thời gian.', 'Free plan activated with no expiry.'));
    await load(false);
  } } }, ...bi('Kích hoạt miễn phí', 'Activate free'));
  planSel.addEventListener('change', update);
  content.replaceChildren(
    el('h3', {}, ...bi('Chọn gói miễn phí', 'Choose a free plan')),
    el('p', { class: 'small muted mono' }, l.id),
    el('div', { class: 'field' }, el('label', { for: 'up-plan' }, ...bi('Gói', 'Plan')), planSel),
    el('div', { class: 'price' }, fmtMoney(0, 'VND')),
    el('p', { class: 'small text-2' }, ...bi('Tất cả các gói đều miễn phí và không giới hạn thời gian. Gói mới áp dụng ngay trên license hiện tại.', 'Every plan is free with no expiry. Your selected plan applies immediately to this license.')),
    msg,
    el('div', { class: 'actions' }, go, el('button', { class: 'btn', type: 'button', on: { click: close } }, ...bi('Huỷ', 'Cancel'))));
  update();
}

// ------------------------------------------------------------------ orders + usage
function ordersCard(orders) {
  const statusBadge = (o) => el('span', { class: 'badge ' + (o.status === 'paid' ? 'ok' : o.status === 'pending' ? 'warn' : o.status === 'refunded' ? 'bad' : '') },
    ...(o.status === 'paid' && o.amount === 0 ? bi('Đã kích hoạt', 'Activated') : ({ paid: bi('Đã hoàn tất', 'Completed'), pending: bi('Chờ xử lý', 'Pending'), cancelled: bi('Đã huỷ', 'Cancelled'), refunded: bi('Đã hoàn tiền', 'Refunded') }[o.status] || [o.status])));
  return el('div', { class: 'card', id: 'orders' }, el('h2', {}, ...bi('Lịch sử kích hoạt', 'Activation history')),
    rtable([['Mã', 'Code'], ['Gói', 'Plan'], ['Số tiền', 'Amount'], ['Trạng thái', 'Status'], ['Ngày tạo', 'Created'], ['Hoàn tất', 'Completed'], ''],
      orders.map((o) => [
        el('span', { class: 'mono' }, o.code), planName(o.plan),
        fmtMoney(o.amount, o.currency), statusBadge(o), fmtDate(o.created_at), o.paid_at ? fmtDate(o.paid_at) : '—',
        o.amount > 0 && o.status !== 'pending' ? el('a', { class: 'btn btn-sm', href: `/invoice?code=${encodeURIComponent(o.code)}` }, ...bi('Chứng từ cũ', 'Legacy receipt')) : '',
      ]), { empty: tr('Chưa có lịch sử kích hoạt.', 'No activations yet.') }));
}

function notificationsBar(list) {
  const visible = list.filter((n) => n.type !== 'pending_orders');
  if (!visible.length) return null;
  const text = (n) => {
    switch (n.type) {
      case 'expired': return bi(`License cũ ${n.license_id} đã hết hạn. Chọn một gói miễn phí để tiếp tục.`, `Legacy license ${n.license_id} expired. Choose a free plan to continue.`);
      case 'expiring': return bi(`License cũ ${n.license_id} sắp hết hạn. Bạn có thể chuyển sang gói miễn phí không giới hạn thời gian.`, `Legacy license ${n.license_id} expires soon. You can activate a free plan with no expiry.`);
      case 'server_limit_reached': return bi(`License ${n.license_id} đã dùng hết ${n.used}/${n.srv} server. Thu hồi máy cũ hoặc chọn gói miễn phí có giới hạn cao hơn.`, `License ${n.license_id} uses all ${n.used}/${n.srv} servers. Revoke an old machine or choose a free plan with higher limits.`);
      default: return [n.type];
    }
  };
  const lic = (id) => state.projects.flatMap((p) => p.licenses).find((l) => l.id === id);
  return el('div', { class: 'notifs', role: 'status' }, visible.map((n) => el('div', { class: `notif ${n.level}` }, el('span', {}, ...text(n)),
    ['expired', 'expiring', 'server_limit_reached'].includes(n.type) && lic(n.license_id)
      ? el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => upgradeModal(lic(n.license_id), { plan: ['indie', 'pro', 'studio', 'enterprise'].includes(n.plan) ? n.plan : 'indie' }) } }, ...bi('Kích hoạt miễn phí', 'Activate free'))
      : null)));
}

async function securityCard(user) {
  const card = el('div', { class: 'card', id: 'security' }, el('h2', {}, ...bi('Xác thực 2 lớp (2FA)', 'Two-factor authentication (2FA)')));
  const me = await api('GET', '/api/v1/me');
  const enabled = me.ok && me.data.user.twofa;
  const msg = el('div', { class: 'form-msg', role: 'alert' });
  const say = (ok, t) => { msg.className = 'form-msg ' + (ok ? 'ok' : 'err'); msg.textContent = t; };
  const rerender = async () => card.replaceWith(await securityCard(user));
  if (enabled) {
    const pw = el('input', { type: 'password', autocomplete: 'current-password', 'aria-label': tr('Mật khẩu', 'Password') });
    const code = el('input', { inputmode: 'numeric', autocomplete: 'one-time-code', 'aria-label': tr('Mã 2FA hoặc mã khôi phục', '2FA or recovery code') });
    card.append(el('p', {}, el('span', { class: 'badge ok' }, ...bi('Đang bật', 'Enabled')), ' ', ...bi('Mỗi lần đăng nhập sẽ cần mã từ ứng dụng xác thực.', 'Every sign-in asks for a code from your authenticator app.')),
      el('details', {}, el('summary', {}, ...bi('Tắt 2FA', 'Disable 2FA')),
        el('div', { class: 'row' }, el('div', {}, el('label', {}, ...bi('Mật khẩu', 'Password')), pw), el('div', {}, el('label', {}, ...bi('Mã 2FA / mã khôi phục', '2FA / recovery code')), code),
          el('button', { class: 'btn btn-danger', type: 'button', on: { click: async () => {
            const r = await api('POST', '/api/v1/me/2fa/disable', { password: pw.value, code: code.value.trim() });
            if (r.ok) return rerender();
            say(false, r.data && r.data.error === 'locked' ? tr('Nhập sai quá nhiều lần, thử lại sau 15 phút.', 'Too many wrong codes, try again in 15 minutes.') : tr('Mật khẩu hoặc mã không đúng.', 'Wrong password or code.'));
          } } }, ...bi('Tắt', 'Disable')))), msg);
    return card;
  }
  if (user.is_admin) card.append(el('div', { class: 'notice' }, ...bi('Tài khoản quản trị bắt buộc bật 2FA trước khi dùng trang Admin.', 'Admin accounts must enable 2FA before using the Admin page.')));
  card.append(el('p', { class: 'text-2' }, ...bi('Bảo vệ tài khoản bằng mã 6 số từ ứng dụng xác thực (Google Authenticator, Authy, 1Password, Bitwarden…).', 'Protect your account with a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password, Bitwarden…).')));
  const start = el('button', { class: 'btn btn-primary', type: 'button', on: { click: async () => {
    const r = await api('POST', '/api/v1/me/2fa/setup', {});
    if (!r.ok) return say(false, errText(r.data && r.data.error));
    const code = el('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, 'aria-label': tr('Mã 6 số', '6-digit code') });
    let qr;
    try { qr = qrSvg(r.data.otpauth, 200); } catch { qr = null; }
    start.replaceWith(el('div', { class: 'tfa-setup' },
      el('ol', { class: 'text-2' },
        el('li', {}, ...bi('Mở ứng dụng xác thực và quét mã QR (hoặc nhập khoá bên dưới).', 'Open your authenticator app and scan the QR code (or enter the key below).')),
        el('li', {}, ...bi('Nhập mã 6 số mà ứng dụng hiển thị để xác nhận.', 'Enter the 6-digit code shown by the app to confirm.'))),
      qr ? el('div', { class: 'qr-box' }, qr) : null,
      el('div', { class: 'key-box small-key' }, el('code', {}, r.data.secret.replace(/(.{4})/g, '$1 ').trim()), el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(r.data.secret) } }, 'Copy')),
      el('p', { class: 'small' }, el('a', { href: r.data.otpauth }, ...bi('Mở trong ứng dụng xác thực trên thiết bị này', 'Open in an authenticator app on this device'))),
      el('div', { class: 'row' }, el('div', {}, el('label', {}, ...bi('Mã 6 số', '6-digit code')), code),
        el('button', { class: 'btn btn-primary', type: 'button', on: { click: async () => {
          const en = await api('POST', '/api/v1/me/2fa/enable', { code: code.value.trim() });
          if (!en.ok) return say(false, tr('Mã không đúng, thử lại với mã mới.', 'Wrong code, try again with a new one.'));
          const box = el('div', { class: 'notice' },
            el('h3', {}, ...bi('Mã khôi phục — lưu lại ngay', 'Recovery codes — save them now')),
            el('p', { class: 'small text-2' }, ...bi('Mỗi mã dùng được một lần khi bạn mất điện thoại. Chúng chỉ hiện lần này.', 'Each code works once if you lose your phone. They are shown only this time.')),
            el('pre', { class: 'recovery' }, en.data.recovery_codes.join('\n')),
            el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(en.data.recovery_codes.join('\n')) } }, ...bi('Copy tất cả', 'Copy all')),
            el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => (user.is_admin ? location.reload() : rerender()) } }, ...bi('Tôi đã lưu', 'I saved them')));
          card.replaceChildren(card.firstChild, box);
        } } }, ...bi('Bật 2FA', 'Enable 2FA')))));
  } } }, ...bi('Thiết lập 2FA', 'Set up 2FA'));
  card.append(start, msg);
  return card;
}

async function sessionsCard() {
  const card = el('div', { class: 'card', id: 'sessions' }, el('h2', {}, ...bi('Thiết bị đang đăng nhập', 'Signed-in devices')));
  const r = await api('GET', '/api/v1/me/sessions');
  if (!r.ok) { card.append(el('div', { class: 'empty' }, errText(r.data && r.data.error))); return card; }
  const reload = async () => card.replaceWith(await sessionsCard());
  card.append(
    rtable([['Thiết bị', 'Device'], 'IP', ['Đăng nhập', 'Signed in'], ['Hoạt động', 'Last active'], ''],
      r.data.sessions.map((x) => [
        el('span', { class: 'small' }, (x.ua || '—').slice(0, 60)), el('span', { class: 'mono small' }, x.ip || '—'), fmtDate(x.created_at, true), fmtDate(x.last_seen, true),
        x.current ? el('span', { class: 'badge ok' }, ...bi('Thiết bị này', 'This device'))
          : el('button', { class: 'btn btn-sm btn-danger', type: 'button', on: { click: async () => { await api('POST', `/api/v1/me/sessions/${x.id}/revoke`, {}); reload(); } } }, ...bi('Đăng xuất', 'Sign out')),
      ])),
    el('div', { class: 'page-actions' }, el('button', { class: 'btn btn-danger', type: 'button', on: { click: async () => {
      if (!confirm(tr('Đăng xuất khỏi mọi thiết bị khác?', 'Sign out of all other devices?'))) return;
      await api('POST', '/api/v1/me/sessions/revoke-all', {}); reload();
    } } }, ...bi('Đăng xuất mọi thiết bị khác', 'Sign out all other devices'))));
  return card;
}

function profileCard(user) {
  const name = el('input', { id: 'pf-name', value: user.name || '', maxlength: 80, autocomplete: 'name' });
  const cur = el('input', { id: 'pf-cur', type: 'password', autocomplete: 'current-password' });
  const nw = el('input', { id: 'pf-new', type: 'password', autocomplete: 'new-password', minlength: 8 });
  const msg = el('div', { class: 'form-msg', role: 'alert' });
  const say = (ok, t) => { msg.className = 'form-msg ' + (ok ? 'ok' : 'err'); msg.textContent = t; };
  return el('div', { class: 'card', id: 'profile' }, el('h2', {}, ...bi('Hồ sơ & bảo mật', 'Profile & security')),
    el('div', { class: 'grid grid-2' },
      el('form', { on: { submit: async (e) => { e.preventDefault(); const r = await api('POST', '/api/v1/me', { name: name.value }); say(r.ok, r.ok ? tr('Đã lưu', 'Saved') : errText(r.data && r.data.error)); } } },
        el('div', { class: 'field' }, el('label', {}, 'Email'), el('input', { value: user.email, disabled: true })),
        el('div', { class: 'field' }, el('label', { for: 'pf-name' }, ...bi('Tên hiển thị', 'Display name')), name),
        el('button', { class: 'btn', type: 'submit' }, ...bi('Lưu hồ sơ', 'Save profile'))),
      el('form', { on: { submit: async (e) => {
        e.preventDefault();
        if (nw.value.length < 8) return say(false, errText('weak_password'));
        const r = await api('POST', '/api/v1/me/password', { current: cur.value, password: nw.value });
        say(r.ok, r.ok ? tr('Đã đổi mật khẩu. Các phiên đăng nhập khác đã bị đăng xuất.', 'Password changed. Other sessions were signed out.') : errText(r.data && r.data.error));
        if (r.ok) { cur.value = ''; nw.value = ''; }
      } } },
        el('div', { class: 'field' }, el('label', { for: 'pf-cur' }, ...bi('Mật khẩu hiện tại', 'Current password')), cur),
        el('div', { class: 'field' }, el('label', { for: 'pf-new' }, ...bi('Mật khẩu mới (≥ 8 ký tự)', 'New password (8+ chars)')), nw),
        el('button', { class: 'btn', type: 'submit' }, ...bi('Đổi mật khẩu', 'Change password')))),
    msg);
}

async function usageCard() {
  const card = el('div', { class: 'card' }, el('h2', {}, ...bi('Sử dụng (14 ngày)', 'Usage (14 days)')));
  const r = await api('GET', '/api/v1/usage?days=14');
  if (!r.ok) { card.append(el('div', { class: 'empty' }, errText(r.data && r.data.error))); return card; }
  const s = r.data.series;
  const keys = [{ key: 'ipv6', label: 'IPv6' }, { key: 'mapped', label: 'UPnP' }, { key: 'punched', label: tr('Xuyên NAT', 'NAT traversal') }, { key: 'lan', label: 'LAN' }];
  const tot = s.reduce((a, d) => a + d.ipv6 + d.mapped + d.punched + d.lan, 0);
  const fails = s.reduce((a, d) => a + d.failures, 0);
  card.append(el('div', { class: 'kv' },
    el('div', {}, el('b', {}, ...bi('Kết nối', 'Connections')), el('span', {}, fmtNum(tot))),
    el('div', {}, el('b', {}, ...bi('Thất bại', 'Failures')), el('span', {}, fmtNum(fails))),
    el('div', {}, el('b', {}, ...bi('Tỉ lệ thành công', 'Success rate')), el('span', {}, tot + fails ? ((tot / (tot + fails)) * 100).toFixed(1) + '%' : '—')),
    el('div', {}, el('b', {}, ...bi('CCU đỉnh', 'Peak CCU')), el('span', {}, fmtNum(Math.max(0, ...s.map((d) => d.ccu_peak)))))));
  card.append(el('div', { class: 'grid grid-2' },
    el('div', {}, el('h3', {}, ...bi('CCU đỉnh mỗi ngày', 'Peak CCU per day')), lineChart(s, 'ccu_peak', 'CCU')),
    el('div', {}, el('h3', {}, ...bi('Kết nối theo phương thức', 'Connections by method')), stackedBars(s, keys))));
  card.append(el('details', {}, el('summary', {}, ...bi('Xem dạng bảng', 'View as table')),
    el('div', {}, dataTable(s, [{ key: 'day', label: tr('Ngày', 'Day') }, { key: 'ccu_peak', label: 'CCU' }, ...keys, { key: 'failures', label: tr('Lỗi', 'Fail') }]))));
  return card;
}

// ------------------------------------------------------------------ page
async function newProject() {
  const name = prompt(tr('Tên dự án mới:', 'New project name:'));
  if (!name) return;
  const r = await api('POST', '/api/v1/projects', { name });
  if (!r.ok) return toast(errText(r.data && r.data.error));
  try { sessionStorage.setItem('peerova_new_key', JSON.stringify({ license_id: r.data.license.id, key: r.data.license.key })); } catch { /* ignore */ }
  load(true);
}

let pendingKey = null;
let roomsTimer = null;

function appIdCard(p) {
  const snippet = `peerova server --app ${p.id} --share "Demo web" --expose https:443`;
  return el('div', { class: 'app-id' },
    el('div', { class: 'app-id-row' },
      el('div', {}, el('div', { class: 'stat-label' }, ...bi('App ID công khai', 'Public app ID')), el('code', { class: 'app-id-code' }, p.id)),
      el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(p.id) } }, ...bi('Copy ID', 'Copy ID'))),
    el('div', { class: 'key-box small-key' }, el('code', {}, snippet), el('button', { class: 'btn btn-sm btn-primary', type: 'button', on: { click: () => copyText(snippet) } }, 'Copy')),
    el('p', { class: 'small text-2' }, ...bi('Server sẽ nhận một mã kết nối 6 ký tự (vd. K7Q2XD). Người được mời chạy ', 'The server gets a 6-char connect code (e.g. K7Q2XD). Invitees run '),
      el('code', {}, 'peerova client K7Q2XD --forward tcp:8443=443'), ...bi(' rồi mở https://localhost:8443. Danh sách công khai: ', ' and open https://localhost:8443. Public directory: '),
      el('a', { href: `/connect?app=${encodeURIComponent(p.id)}` }, `/connect?app=${p.id}`)));
}

async function roomsSection(p) {
  const r = await api('GET', `/api/v1/projects/${encodeURIComponent(p.id)}/lobbies`);
  if (!r.ok) return el('div', { class: 'empty' }, errText(r.data && r.data.error));
  const d = r.data;
  const series = [];
  const byMin = new Map(d.series.map((x) => [x.minute, x.players]));
  const nowMin = Math.floor(d.now / 60);
  for (let m = nowMin - 59; m <= nowMin; m++) series.push(byMin.get(m) ?? 0);
  series[series.length - 1] = d.players;
  return el('div', {},
    el('div', { class: 'rooms-head' },
      el('div', {}, el('div', { class: 'stat-label' }, ...bi('Đang kết nối (tất cả dịch vụ)', 'Connected (all services)')), el('div', { class: 'stat-value' }, fmtNum(d.players)),
        el('div', { class: 'small muted' }, ...bi(`${d.lobbies.length} dịch vụ chia sẻ đang chạy · 60 phút gần nhất`, `${d.lobbies.length} live shared services · last 60 min`))),
      sparkline(series, { label: tr('Tổng người kết nối', 'Total connected') })),
    rtable([['Mã', 'Code'], ['Tên', 'Name'], ['Kết nối', 'Players'], ['Công khai', 'Public'], ['Heartbeat', 'Heartbeat'], ['Phiên bản', 'Version'], ['Khu vực', 'Region'], ''],
      d.lobbies.map((l) => [
        el('code', { class: 'room-code' }, l.code), l.name || '—', `${fmtNum(l.players)} / ${l.max ? fmtNum(l.max) : '∞'}`,
        l.public ? el('span', { class: 'badge ok' }, ...bi('Công khai', 'Public')) : el('span', { class: 'badge' }, ...bi('Riêng', 'Private')),
        tr(`${l.age}s trước`, `${l.age}s ago`), l.version || '—', l.region || '—',
        el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => copyText(`peerova client ${l.code}`) } }, ...bi('Copy lệnh', 'Copy command')),
      ]), { empty: tr('Chưa có dịch vụ chia sẻ nào đang chạy. Chạy server với --app và --share để xuất hiện ở đây.', 'No live shared services yet. Start a server with --app and --share to see it here.') }));
}

async function renderRooms(body, first) {
  if (first) body.replaceChildren(el('div', { class: 'empty' }, '…'));
  const cards = [];
  for (const p of state.projects) {
    cards.push(el('div', { class: 'card' }, el('div', { class: 'lic-top' }, el('h2', {}, p.name), el('span', { class: 'badge accent' }, ...bi('tự làm mới 5 giây', 'auto-refresh 5 s'))),
      appIdCard(p), await roomsSection(p)));
  }
  if (document.getElementById('tab-rooms')?.getAttribute('aria-selected') === 'true') body.replaceChildren(el('div', { class: 'grid' }, cards));
}

async function renderTab(id, body) {
  clearInterval(roomsTimer);
  if (id === 'rooms') {
    await renderRooms(body, true);
    roomsTimer = setInterval(() => { if (!document.hidden) renderRooms(body, false); }, 5000);
    return;
  }
  if (id === 'licenses') {
    const keyHolder = el('div', { id: 'first-key' });
    if (pendingKey) keyHolder.append(keyBox(pendingKey.key, pendingKey.license_id));
    body.replaceChildren(keyHolder, el('div', { class: 'grid' }, state.projects.map((p) => el('div', { class: 'card' },
      el('div', { class: 'lic-top' }, el('h2', {}, p.name), el('span', { class: 'mono small muted' }, p.id),
        el('div', { class: 'proj-actions' },
          el('button', { class: 'btn btn-sm', type: 'button', on: { click: () => renameProjectDialog(p, (name) => api('POST', `/api/v1/projects/${p.id}`, { name }), () => load(false)) } }, ...bi('Đổi tên', 'Rename')),
          el('button', { class: 'btn btn-sm btn-danger-ghost', type: 'button', on: { click: () => deleteProjectDialog(p, (confirm) => api('DELETE', `/api/v1/projects/${p.id}`, { confirm }), () => load(false)) } }, ...bi('Xoá dự án', 'Delete project')))),
      p.licenses.length ? p.licenses.map((l) => licenseBlock(l, state.now)) : el('div', { class: 'empty' }, ...bi('Chưa có license.', 'No license yet.'))))));
  } else if (id === 'usage') {
    body.replaceChildren(el('div', { class: 'empty' }, '…'));
    body.replaceChildren(await usageCard());
  } else if (id === 'orders') body.replaceChildren(ordersCard(state.orders));
  else if (id === 'profile') { body.replaceChildren(profileCard(state.user), el('div', { class: 'grid dash-section' }, await securityCard(state.user)), el('div', { class: 'grid dash-section' }, await sessionsCard())); }
}

async function load(showKey = true) {
  const r = await api('GET', '/api/v1/dashboard');
  if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); return; }
  if (!r.ok) { app.replaceChildren(el('div', { class: 'empty' }, errText(r.data && r.data.error))); return; }
  state = r.data;
  let newKey = null;
  if (showKey) {
    try { newKey = JSON.parse(sessionStorage.getItem('peerova_new_key') || 'null'); sessionStorage.removeItem('peerova_new_key'); } catch { /* ignore */ }
  }
  if (newKey && newKey.key) pendingKey = newKey;
  const actions = [
    adminEntry(state.user) === 'open' ? el('a', { class: 'btn btn-sm btn-primary', href: '/admin', id: 'dash-admin' }, ...bi('Trang quản trị', 'Admin console')) : null,
    el('a', { class: 'btn btn-sm', href: '/docs#license-setup' }, ...bi('Hướng dẫn', 'Guide')),
    el('button', { class: 'btn btn-sm', type: 'button', on: { click: newProject } }, ...bi('+ Dự án', '+ Project')),
    el('button', { class: 'btn btn-sm', type: 'button', on: { click: async () => { await api('POST', '/api/v1/auth/logout'); location.href = '/'; } } }, ...bi('Đăng xuất', 'Log out')),
  ];
  const TABS = [
    { id: 'licenses', label: ['License & server', 'Licenses & servers'] },
    { id: 'rooms', label: ['Dịch vụ chia sẻ', 'Shared services'] },
    { id: 'usage', label: ['Sử dụng', 'Usage'] },
    { id: 'orders', label: ['Lịch sử kích hoạt', 'Activation history'] },
    { id: 'profile', label: ['Hồ sơ', 'Profile'] },
  ];
  const shell = tabShell(TABS, (id) => renderTab(id, shell.body), 'Dashboard');
  const adminPrompt = adminEntry(state.user) === 'setup'
    ? el('div', { class: 'notice', id: 'admin-2fa-prompt' }, el('b', {}, ...bi('Bật 2FA để mở trang quản trị', 'Enable 2FA to open the admin console')), ' ',
      el('a', { href: '/dashboard#profile', on: { click: (e) => { e.preventDefault(); history.replaceState(null, '', '#profile'); shell.select('profile'); } } }, ...bi('Hồ sơ → Bảo mật 2FA', 'Profile → 2FA security')))
    : '';
  const verifyBanner = state.user.email_verified === false
    ? el('div', { class: 'notice', id: 'verify-banner' },
      el('b', {}, ...bi('Xác nhận email của bạn', 'Verify your email')), ' ',
      ...bi(`Chúng tôi đã gửi link xác nhận tới ${state.user.email}. Cần xác nhận để kích hoạt license miễn phí hoặc dùng quyền quản trị.`, `We sent a verification link to ${state.user.email}. Verification is needed to activate a free license or use admin rights.`), ' ',
      el('button', { class: 'btn btn-sm', type: 'button', on: { click: async (e) => {
        e.currentTarget.disabled = true;
        const r = await api('POST', '/api/v1/auth/verify/resend', {});
        toast(r.ok ? tr('Đã gửi lại email xác nhận', 'Verification email sent') : errText(r.data && r.data.error));
      } } }, ...bi('Gửi lại email xác nhận', 'Resend verification email')))
    : '';
  app.replaceChildren(pageHead('Bảng điều khiển', 'Dashboard', state.user.email, actions), verifyBanner, adminPrompt, notificationsBar(state.notifications) || '', shell.node);
  shell.select(shell.active);

  const q = new URLSearchParams(location.search);
  if ((q.get('activate') || q.get('upgrade')) && showKey) {
    const lic = state.projects.flatMap((p) => p.licenses)[0];
    if (lic) upgradeModal(lic, { plan: q.get('activate') || q.get('upgrade') });
    history.replaceState(null, '', '/dashboard');
  }
}

document.addEventListener('langchange', () => { if (state) load(false); });
load(true);
