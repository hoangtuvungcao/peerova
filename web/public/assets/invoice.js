import { $, el, bi, tr, api, errText, initChrome, fmtDate, fmtMoney, fmtNum, brandMark, brandWord } from './common.js';

initChrome();
$('#print').addEventListener('click', () => window.print());
const box = $('#invoice');
const code = new URLSearchParams(location.search).get('code') || '';
const PLAN = { indie: 'Indie', pro: 'Pro', studio: 'Studio', enterprise: 'Enterprise', dev: 'Dev' };
const STATUS = {
  paid: ['ĐÃ THANH TOÁN', 'PAID', 'paid'], pending: ['CHỜ THANH TOÁN', 'AWAITING PAYMENT', 'pending'],
  cancelled: ['ĐÃ HUỶ', 'CANCELLED', 'cancelled'], refunded: ['ĐÃ HOÀN TIỀN', 'REFUNDED', 'refunded'],
};
const METHOD = {
  payos: ['PayOS (VietQR)', 'PayOS (VietQR)'],
  sepay: ['Chuyển khoản ngân hàng', 'Bank transfer'],
  lemonsqueezy: ['Thẻ quốc tế (Lemon Squeezy)', 'Card (Lemon Squeezy)'],
  manual: ['Xác nhận thủ công', 'Confirmed manually'],
  free: ['Kích hoạt miễn phí', 'Free activation'],
};
const lines = (...xs) => xs.filter(Boolean).flatMap((x, i) => (i ? [el('br'), x] : [x]));

async function render() {
  const r = await api('GET', `/api/v1/orders/${encodeURIComponent(code)}/invoice`);
  if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); return; }
  if (!r.ok) { box.replaceChildren(el('div', { class: 'empty' }, errText(r.data && r.data.error))); return; }
  const { order: o, buyer, seller, license, item = {} } = r.data;
  const st = o.status === 'paid' && o.amount === 0 ? ['ĐÃ KÍCH HOẠT', 'ACTIVATED', 'paid'] : STATUS[o.status] || [o.status, o.status, 'pending'];
  document.title = `${tr('Hoá đơn', 'Invoice')} #${o.code} — Peerova`;
  const method = o.status === 'paid' || o.status === 'refunded'
    ? (METHOD[o.provider] ? tr(...METHOD[o.provider]) : (o.provider || '—'))
    : tr('Chưa thanh toán', 'Not paid yet');
  const free = o.provider === 'free' || o.amount === 0;
  const term = free ? tr('Không giới hạn thời gian', 'No expiry') : `${o.months} ${tr('tháng', o.months > 1 ? 'months' : 'month')}`;
  const limits = item.srv ? tr(`${fmtNum(item.srv)} server · tối đa ${fmtNum(item.ccu)} người chơi đồng thời mỗi server`, `${fmtNum(item.srv)} server${item.srv > 1 ? 's' : ''} · up to ${fmtNum(item.ccu)} concurrent players per server`) : '';
  box.replaceChildren(
    el('div', { class: 'invoice-head' },
      el('div', { class: 'inv-seller' }, el('div', { class: 'brand' }, brandMark(34), brandWord(26)),
        el('p', { class: 'small' }, ...lines(el('b', {}, seller.name), seller.address, seller.tax_id ? `${tr('MST', 'Tax ID')}: ${seller.tax_id}` : '', seller.email, seller.phone, seller.website))),
      el('div', { class: 'inv-meta' }, el('h1', {}, ...bi('Hoá đơn', 'Invoice')), el('p', { class: 'mono' }, `#${o.code}`),
        el('p', { class: 'small' }, ...bi('Ngày lập: ', 'Issued: '), fmtDate(o.created_at)),
        o.paid_at ? el('p', { class: 'small' }, ...bi('Ngày thanh toán: ', 'Paid on: '), fmtDate(o.paid_at)) : null,
        el('span', { class: `inv-status inv-${st[2]}` }, ...bi(st[0], st[1])))),
    el('div', { class: 'inv-parties' },
      el('div', {}, el('div', { class: 'inv-label' }, ...bi('Khách hàng', 'Bill to')), el('p', { class: 'small' }, ...lines(buyer.name ? el('b', {}, buyer.name) : '', buyer.email))),
      el('div', {}, el('div', { class: 'inv-label' }, ...bi('Thanh toán qua', 'Payment method')), el('p', { class: 'small' }, method))),
    el('div', { class: 'inv-table' }, el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, ...bi('Mô tả', 'Description')), el('th', {}, ...bi('Thời hạn', 'Term')), el('th', { class: 'num' }, ...bi('Thành tiền', 'Amount')))),
      el('tbody', {}, el('tr', { class: 'inv-item' },
        el('td', {}, el('b', {}, `Peerova ${o.plan === 'trial' ? tr('Gói cũ', 'Legacy') : PLAN[o.plan] || o.plan} — ${tr('license', 'license')} ${term}`),
          limits ? el('div', { class: 'small' }, limits) : null,
          license ? el('div', { class: 'small mono inv-sub' }, `${license.id}${license.project ? ' · ' + license.project : ''}`) : null),
        el('td', {}, term),
        el('td', { class: 'num' }, fmtMoney(o.amount, o.currency)))))),
    el('div', { class: 'total' }, ...bi('Tổng cộng: ', 'Total: '), fmtMoney(o.amount, o.currency)),
    el('p', { class: 'small inv-note' }, ...bi(
      `Chứng từ điện tử do hệ thống Peerova phát hành, không phải hoá đơn GTGT. Giá chưa gồm thuế (nếu có). Cần hoá đơn VAT, vui lòng liên hệ${seller.email ? ' ' + seller.email : ''} kèm mã đơn #${o.code}.`,
      `Electronic receipt issued by Peerova; not a VAT invoice. Prices exclude taxes (if any). For a VAT invoice please contact${seller.email ? ' ' + seller.email : ' us'} with order code #${o.code}.`)));
}
render();
document.addEventListener('langchange', render);
