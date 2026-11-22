import { $, $$, el, bi, initChrome, fmtMoney, fmtNum, loadPlans } from './common.js';

initChrome();
const DEFAULTS = {
  dev: { srv: 1, ccu: 3, vnd: 0, usd: 0 }, trial: { srv: 1, ccu: 50, days: 14 },
  indie: { srv: 2, ccu: 200, vnd: 49000, usd: 2, buyable: true },
  pro: { srv: 5, ccu: 1000, vnd: 129000, usd: 5, buyable: true },
  studio: { srv: 15, ccu: 5000, vnd: 399000, usd: 16, buyable: true },
  enterprise: { contact: true, vnd: 1490000, usd: 59 },
};
let plans = DEFAULTS, contact = '', cur = 'VND', period = 1;

const price = (p) => {
  const mult = period === 12 ? 10 : 1;
  return cur === 'VND' ? fmtMoney(p.vnd * mult, 'VND') : fmtMoney(Math.round(p.usd * 100) * mult, 'USD');
};

function card(key, { featured = false, title, desc, priceNode, items, cta }) {
  return el('article', { class: 'card plan' + (featured ? ' featured' : '') },
    el('div', { class: 'lic-top' }, el('h3', {}, ...title), featured ? el('span', { class: 'badge accent' }, ...bi('Phổ biến', 'Popular')) : null),
    el('p', { class: 'text-2 small' }, ...desc),
    el('div', { class: 'price' }, ...priceNode),
    el('ul', {}, items.map((i) => el('li', {}, ...i))),
    cta);
}

function render() {
  const root = $('#plans');
  const per = period === 12 ? bi(' /năm', ' /year') : bi(' /tháng', ' /month');
  const lim = (p) => [bi(`${fmtNum(p.srv)} server`, `${fmtNum(p.srv)} server${p.srv > 1 ? 's' : ''}`), bi(`tối đa ${fmtNum(p.ccu)} người chơi đồng thời mỗi server`, `up to ${fmtNum(p.ccu)} concurrent players per server`)];
  const common = () => [bi('Không giới hạn băng thông', 'Unlimited bandwidth'), bi('Mọi giao thức TCP/UDP', 'All TCP/UDP protocols'), bi('Mạng riêng ảo cho game', 'Private network for games')];
  const ban = () => bi('Cấm người chơi theo địa chỉ', 'Ban players by address');
  const hide = () => bi('Ẩn IP máy chủ (chống DDoS)', 'Hide server IP (anti-DDoS)');
  const buy = (k) => el('a', { class: 'btn ' + (k === 'pro' ? 'btn-primary' : ''), href: `/dashboard?upgrade=${k}&months=${period}&currency=${cur}` }, ...bi('Mua gói này', 'Buy this plan'));
  root.replaceChildren(
    card('dev', { title: bi('Dev', 'Dev'), desc: bi('Không cần key. Để thử và phát triển.', 'No key needed. For trying and building.'),
      priceNode: [bi('Miễn phí', 'Free')], items: [...lim(plans.dev), bi('Core tự giới hạn, không cần mạng', 'Enforced by the core, works offline')],
      cta: el('a', { class: 'btn', href: '/download' }, ...bi('Tải về', 'Download')) }),
    card('trial', { title: bi('Dùng thử', 'Trial'), desc: bi(`${plans.trial.days || 14} ngày, tự tạo khi đăng ký.`, `${plans.trial.days || 14} days, created on signup.`),
      priceNode: [bi('0đ', '$0')], items: [...lim(plans.trial), ...common(), ban(), hide()],
      cta: el('a', { class: 'btn', href: '/signup' }, ...bi('Bắt đầu dùng thử', 'Start trial')) }),
    card('indie', { title: ['Indie'], desc: bi('Cho cá nhân, team nhỏ, dự án cộng đồng.', 'For individuals, small teams and community projects.'),
      priceNode: [price(plans.indie), el('small', {}, ...per)], items: [...lim(plans.indie), ...common(), ban(), bi('Mã kết nối 6 ký tự', '6-char connect codes'), bi('Thống kê kết nối', 'Connection analytics')], cta: buy('indie') }),
    card('pro', { featured: true, title: ['Pro'], desc: bi('Cho sản phẩm đang tăng trưởng: dịch vụ công khai, metrics.', 'For growing products: public services, metrics.'),
      priceNode: [price(plans.pro), el('small', {}, ...per)], items: [...lim(plans.pro), ...common(), ban(), hide(), bi('Danh sách dịch vụ công khai', 'Public service directory'), bi('Metrics Prometheus', 'Prometheus metrics'), bi('Access token + audit log', 'Access tokens + audit log')], cta: buy('pro') }),
    card('studio', { title: ['Studio'], desc: bi('Cho sản phẩm chạy thật, nhiều site / khu vực.', 'For production workloads across sites and regions.'),
      priceNode: [price(plans.studio), el('small', {}, ...per)], items: [...lim(plans.studio), ...common(), ban(), hide(), bi('Mọi tính năng Pro', 'Everything in Pro'), bi('Hỗ trợ ưu tiên', 'Priority support')], cta: buy('studio') }),
    card('enterprise', { title: ['Enterprise'], desc: bi('10.000+ người chơi mỗi server — cấu hình riêng khi cần nhiều hơn. Có thể tự host máy chủ license.', '10,000+ players per server — custom setup for more. May self-host the license authority.'),
      priceNode: [el('small', {}, ...bi('từ ', 'from ')), price(plans.enterprise), el('small', {}, ...per)], items: [bi('10.000+ người chơi mỗi server — cấu hình riêng khi cần nhiều hơn', '10,000+ players per server — custom setup for more'), hide(), bi('Tự host authority', 'Self-hosted authority'), bi('SLA + hỗ trợ riêng', 'SLA + dedicated support'), bi('Hợp đồng & hoá đơn VAT', 'Contract & VAT invoicing')],
      cta: el('a', { class: 'btn', href: '#enterprise' }, ...bi('Liên hệ', 'Contact us')) }),
  );
}

for (const b of $$('[data-cur]')) b.addEventListener('click', () => { cur = b.dataset.cur; $$('[data-cur]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); render(); });
for (const b of $$('[data-period]')) b.addEventListener('click', () => { period = +b.dataset.period; $$('[data-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); render(); });
if (document.documentElement.getAttribute('data-lang') === 'en') { cur = 'USD'; $$('[data-cur]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.cur === 'USD'))); }
document.addEventListener('langchange', render);
render();
loadPlans().then((j) => {
  if (j && j.plans) { plans = { ...DEFAULTS, ...j.plans }; contact = j.contact || ''; render(); }
  const ec = $('#ent-contact');
  if (ec && contact) ec.setAttribute('href', `mailto:${contact}?subject=peerova%20Enterprise`);
}).catch(() => {});
