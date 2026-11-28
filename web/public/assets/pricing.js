import { $, el, bi, initChrome, fmtMoney, fmtNum, loadPlans, bindPlans } from './common.js?v=20261128-free1';

initChrome();
let plans = null, loading = false, failed = false;

function card(key, { featured = false, title, desc, items, cta }) {
  return el('article', { class: 'card plan' + (featured ? ' featured' : '') + (key === 'dev' ? ' plan-secondary' : ''), 'data-plan-key': key },
    el('div', { class: 'lic-top' }, el('h3', {}, ...title), featured ? el('span', { class: 'badge accent' }, ...bi('Phổ biến', 'Popular')) : null),
    el('p', { class: 'text-2 small' }, ...desc),
    el('div', { class: 'price' }, fmtMoney(0, 'VND')),
    el('p', { class: 'small text-2' }, ...bi('Miễn phí · Không giới hạn thời gian', 'Free · No time limit')),
    el('ul', {}, items.map((item) => el('li', {}, ...item))), cta);
}

function render() {
  const root = $('#plans');
  const status = $('#pricing-state');
  if (status) status.replaceChildren(...(loading ? bi('Đang tải các gói miễn phí…', 'Loading free plans…') : failed ? bi('Chưa tải được các gói. Vui lòng thử lại.', 'Could not load the plans. Please retry.') : bi('Mọi gói đều miễn phí. Không cần thanh toán.', 'Every plan is free. No payment required.')), ...(failed ? [el('button', { class: 'btn btn-sm', type: 'button', on: { click: refresh } }, ...bi('Thử lại', 'Retry'))] : []));
  if (!plans) {
    root.replaceChildren(el('div', { class: 'pricing-empty', role: 'status' }, ...bi(loading ? 'Đang tải các gói…' : 'Các gói tạm thời chưa khả dụng.', loading ? 'Loading plans…' : 'Plans are temporarily unavailable.')));
    return;
  }
  const lim = (p) => [bi(`${fmtNum(p.srv)} server`, `${fmtNum(p.srv)} server${p.srv > 1 ? 's' : ''}`), bi(`tối đa ${fmtNum(p.ccu)} người chơi đồng thời mỗi server`, `up to ${fmtNum(p.ccu)} concurrent players per server`)];
  const common = () => [bi('Không giới hạn băng thông', 'Unlimited bandwidth'), bi('Mọi giao thức TCP/UDP', 'All TCP/UDP protocols'), bi('Mạng riêng ảo cho game', 'Private network for games')];
  const ban = () => bi('Cấm người chơi theo địa chỉ', 'Ban players by address');
  const hide = () => bi('Ẩn IP máy chủ (chống DDoS)', 'Hide server IP (anti-DDoS)');
  const activate = (key) => plans[key].buyable !== false
    ? el('a', { class: 'btn ' + (key === 'pro' ? 'btn-primary' : ''), href: `/dashboard?activate=${key}` }, ...bi('Kích hoạt miễn phí', 'Activate free'))
    : el('button', { class: 'btn', type: 'button', disabled: true }, ...bi('Tạm chưa khả dụng', 'Currently unavailable'));
  root.replaceChildren(
    card('indie', { title: ['Indie'], desc: bi('Cho cá nhân, team nhỏ, dự án cộng đồng.', 'For individuals, small teams and community projects.'), items: [...lim(plans.indie), ...common(), ban(), bi('Mã kết nối 6 ký tự', '6-char connect codes'), bi('Thống kê kết nối', 'Connection analytics')], cta: activate('indie') }),
    card('pro', { featured: true, title: ['Pro'], desc: bi('Cho dịch vụ công khai, metrics và kiểm soát truy cập.', 'For public services, metrics and access controls.'), items: [...lim(plans.pro), ...common(), ban(), hide(), bi('Danh sách dịch vụ công khai', 'Public service directory'), bi('Metrics Prometheus', 'Prometheus metrics'), bi('Access token + audit log', 'Access tokens + audit log')], cta: activate('pro') }),
    card('studio', { title: ['Studio'], desc: bi('Cho sản phẩm chạy thật, nhiều site / khu vực.', 'For production workloads across sites and regions.'), items: [...lim(plans.studio), ...common(), ban(), hide(), bi('Mọi tính năng Pro', 'Everything in Pro'), bi('Hỗ trợ ưu tiên', 'Priority support')], cta: activate('studio') }),
    card('enterprise', { title: ['Enterprise'], desc: bi('Cho quy mô lớn và hạ tầng riêng.', 'For larger deployments and private infrastructure.'), items: [...lim(plans.enterprise), ...common(), hide(), bi('Tự host máy chủ license', 'Self-hosted license authority'), bi('Tích hợp SSO/IdP và audit log', 'SSO/IdP integration and audit logs')], cta: activate('enterprise') }),
    card('dev', { title: ['Dev'], desc: bi('Không cần key. Để phát triển và bắt đầu ngay.', 'No key needed. For development and getting started.'), items: [...lim(plans.dev), bi('Core tự giới hạn, không cần mạng', 'Enforced by the core, works offline')], cta: el('a', { class: 'btn', href: '/download' }, ...bi('Tải về miễn phí', 'Download free')) }),
  );
}

async function refresh() {
  if (loading) return;
  loading = true; failed = false; render();
  const data = await loadPlans();
  const keys = ['dev', 'indie', 'pro', 'studio', 'enterprise'];
  if (data?.plans && keys.every((key) => data.plans[key] && typeof data.plans[key] === 'object')) {
    plans = data.plans;
    await bindPlans(document, data);
  } else { plans = null; failed = true; }
  loading = false; render();
}

document.addEventListener('langchange', render);
refresh();
window.addEventListener('focus', refresh);
