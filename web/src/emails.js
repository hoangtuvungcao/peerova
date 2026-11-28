// Bilingual (VI first, then EN) transactional email templates. Returns { subject, text, html }.
// All dynamic values are HTML-escaped. Brand colours: coral #FF7A59 → azure #5B8CFF.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const money = (amount, cur) => (cur === 'VND' ? `${new Intl.NumberFormat('vi-VN').format(amount)} đ` : `$${(amount / 100).toFixed(2)}`);
const PLAN = { trial: 'Trial', indie: 'Indie', pro: 'Pro', studio: 'Studio', enterprise: 'Enterprise', dev: 'Dev', none: '—' };

function layout({ title, vi, en, cta, ctaLabel }) {
  const block = (paras) => paras.map((p) => `<p style="margin:0 0 12px;line-height:1.55">${p}</p>`).join('');
  const button = cta ? `<p style="margin:20px 0"><a href="${esc(cta)}" style="display:inline-block;background:#5B8CFF;background-image:linear-gradient(120deg,#FF7A59,#C77DDB,#5B8CFF);color:#0A0E18;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:10px">${esc(ctaLabel)}</a></p>` : '';
  return `<!doctype html><html><body style="margin:0;background:#F7F8FC;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#0B1220">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #DDE3EE;border-radius:14px;overflow:hidden">
<tr><td style="height:6px;background:#5B8CFF;background-image:linear-gradient(90deg,#FF7A59,#5B8CFF)"></td></tr>
<tr><td style="padding:24px 28px 8px"><span style="font-size:22px;font-weight:800;letter-spacing:-.02em"><span style="color:#E2553A">P</span>eero<span style="color:#2F6BEB">v</span>a</span></td></tr>
<tr><td style="padding:8px 28px 4px"><h1 style="font-size:20px;margin:0 0 14px">${esc(title)}</h1>${block(vi)}${button}</td></tr>
<tr><td style="padding:0 28px 8px"><hr style="border:0;border-top:1px solid #DDE3EE;margin:8px 0 16px"><div style="color:#3E4A60;font-size:14px">${block(en)}</div></td></tr>
<tr><td style="padding:8px 28px 24px;color:#6A768C;font-size:12px">Peerova — kết nối trực tiếp mọi dịch vụ sau NAT · direct, end-to-end encrypted.<br>Email tự động, vui lòng không trả lời nếu không cần. / Automated email.</td></tr>
</table></td></tr></table></body></html>`;
}
const strip = (html) => html.replace(/<a href="([^"]*)">([^<]*)<\/a>/g, '$2 ($1)').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
function make(subject, title, vi, en, cta, ctaLabel) {
  const text = [title, '', ...vi.map(strip), ...(cta ? ['', `${ctaLabel}: ${cta}`] : []), '', '— English —', ...en.map(strip), '', 'Peerova'].join('\n');
  return { subject, text, html: layout({ title, vi, en, cta, ctaLabel }) };
}

export const templates = {
  test: ({ site }) => make('Peerova: email thử / test email', 'Email thử thành công', ['Cấu hình SMTP của website Peerova hoạt động.'], ['SMTP configuration of your Peerova site works.'], site, 'Mở website / Open site'),

  forgot: ({ link, minutes }) => make('Đặt lại mật khẩu Peerova / Reset your password', 'Đặt lại mật khẩu',
    [`Bạn (hoặc ai đó) vừa yêu cầu đặt lại mật khẩu. Link dùng được một lần trong ${minutes} phút.`, 'Nếu không phải bạn, hãy bỏ qua email này — mật khẩu không đổi.'],
    [`Someone requested a password reset. The link works once, for ${minutes} minutes.`, 'If it was not you, ignore this email — your password stays the same.'], link, 'Đặt mật khẩu mới / Set a new password'),

  verify: ({ link, hours }) => make('Xác nhận email Peerova / Verify your email', 'Xác nhận địa chỉ email',
    [`Bấm nút bên dưới để xác nhận email và kích hoạt gói miễn phí, không giới hạn thời gian. Link dùng được một lần trong ${hours} giờ.`, 'Nếu bạn không đăng ký Peerova, hãy bỏ qua email này.'],
    [`Click the button below to verify your email and activate your free plan with no expiry. The link works once, for ${hours} hours.`, 'If you did not sign up for Peerova, ignore this email.'],
    link, 'Xác nhận email / Verify email'),

  welcome: ({ name, keyHint, site, srv = 1, ccu = 3 }) => make('Chào mừng đến Peerova — miễn phí / Welcome', `Chào ${name || 'bạn'}!`,
    [`Tài khoản đã sẵn sàng. Gói miễn phí (${srv} server · ${ccu} kết nối) không giới hạn thời gian. Bạn có thể chọn miễn phí các gói lớn hơn trong dashboard.`,
      `Key kết thúc bằng <code>…${esc(keyHint)}</code>. Vì lý do bảo mật, email không chứa key đầy đủ — key chỉ hiện một lần trong dashboard (có thể tạo key mới bất cứ lúc nào).`],
    [`Your account is ready. Your free plan (${srv} server${srv > 1 ? 's' : ''} · ${ccu} connections) has no expiry. You can select larger plans for free in the dashboard.`,
      `Your key ends with <code>…${esc(keyHint)}</code>. For security, emails never contain the full key — it is shown once in the dashboard (you can regenerate it any time).`],
    `${site}/dashboard`, 'Mở dashboard / Open dashboard'),

  orderCreated: ({ order, payment, site }) => {
    const lines = [`Đơn <b>#${esc(order.code)}</b>: gói ${esc(PLAN[order.plan] || order.plan)} × ${order.months} tháng — <b>${money(order.amount, order.currency)}</b>.`];
    const en = [`Order <b>#${esc(order.code)}</b>: ${esc(PLAN[order.plan] || order.plan)} plan × ${order.months} month(s) — <b>${money(order.amount, order.currency)}</b>.`];
    if (payment && payment.method === 'bank_transfer') {
      if (payment.account) { lines.push(`Chuyển khoản: ${esc(payment.bank_id)} · STK <b>${esc(payment.account)}</b>${payment.account_name ? ' · ' + esc(payment.account_name) : ''}.`); en.push(`Bank transfer: ${esc(payment.bank_id)} · account <b>${esc(payment.account)}</b>.`); }
      lines.push(`Nội dung chuyển khoản (bắt buộc đúng): <b>${esc(payment.content)}</b>. License tự kích hoạt khi tiền về.`);
      en.push(`Transfer note (must match exactly): <b>${esc(payment.content)}</b>. The license activates automatically when the payment arrives.`);
      if (payment.qr_url) { lines.push(`Mã VietQR: <a href="${esc(payment.qr_url)}">mở ảnh QR</a>.`); en.push(`VietQR: <a href="${esc(payment.qr_url)}">open QR image</a>.`); }
    } else if (payment && payment.method === 'redirect') {
      lines.push(`Thanh toán bằng thẻ: <a href="${esc(payment.url)}">trang thanh toán</a>.`); en.push(`Pay by card: <a href="${esc(payment.url)}">checkout page</a>.`);
    }
    return make(`Peerova: đơn hàng #${order.code} / order created`, 'Đơn hàng đã tạo', lines, en, `${site}/dashboard#orders`, 'Xem đơn hàng / View order');
  },

  paymentConfirmed: ({ order, expires, site, permanent = false, currentPlan }) => make(`Peerova: đã nhận thanh toán #${order.code} / payment received`, 'Đã nhận thanh toán',
    [permanent ? `Đã ghi nhận thanh toán cho đơn cũ. Gói miễn phí <b>${esc(PLAN[currentPlan] || currentPlan)}</b> hiện tại được giữ nguyên, không giới hạn thời gian.` : `Cảm ơn bạn! Gói <b>${esc(PLAN[order.plan] || order.plan)}</b> đã được kích hoạt/gia hạn tới <b>${fmtDate(expires)}</b>.`, `Hoá đơn: <a href="${esc(site)}/invoice?code=${esc(order.code)}">#${esc(order.code)}</a>.`],
    [permanent ? `Payment for the earlier order has been recorded. Your current free <b>${esc(PLAN[currentPlan] || currentPlan)}</b> plan is unchanged and has no expiry.` : `Thank you! Your <b>${esc(PLAN[order.plan] || order.plan)}</b> plan is active until <b>${fmtDate(expires)}</b>.`, `Invoice: <a href="${esc(site)}/invoice?code=${esc(order.code)}">#${esc(order.code)}</a>.`],
    `${site}/invoice?code=${order.code}`, 'Xem hoá đơn / View invoice'),

  expiring: ({ license, days, site }) => make(`Peerova: license hết hạn sau ${days} ngày / expires in ${days} day(s)`, `License hết hạn sau ${days} ngày`,
    [`License <code>${esc(license.id)}</code> (gói ${esc(PLAN[license.plan] || license.plan)}) hết hạn ngày <b>${fmtDate(license.expires_at)}</b>.`, 'Gia hạn sớm để server không bị gián đoạn — thời gian còn lại được cộng dồn.'],
    [`License <code>${esc(license.id)}</code> (${esc(PLAN[license.plan] || license.plan)} plan) expires on <b>${fmtDate(license.expires_at)}</b>.`, 'Renew early to avoid interruption — remaining time stacks.'],
    `${site}/dashboard`, 'Gia hạn / Renew'),

  expired: ({ license, site }) => make('Peerova: license đã hết hạn / license expired', 'License đã hết hạn',
    [`License <code>${esc(license.id)}</code> đã hết hạn ngày <b>${fmtDate(license.expires_at)}</b>. Server còn chạy tối đa 7 ngày theo lease cuối cùng, sau đó về chế độ dev (1 server, 3 kết nối).`],
    [`License <code>${esc(license.id)}</code> expired on <b>${fmtDate(license.expires_at)}</b>. Servers keep running for up to 7 days on their last lease, then fall back to dev mode (1 server, 3 connections).`],
    `${site}/dashboard`, 'Gia hạn / Renew'),

  projectDeleted: ({ site, project, when, by }) => make('Peerova: dự án đã bị xoá / project deleted', 'Dự án đã bị xoá',
    [`Dự án <b>${esc(project)}</b> vừa bị xoá lúc ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC${by ? ' bởi quản trị viên' : ''}. License của dự án đã bị thu hồi, đơn chưa thanh toán đã huỷ và mã kết nối đã bị gỡ.`, 'Nếu không phải bạn, hãy đổi mật khẩu ngay và liên hệ chúng tôi.'],
    [`The project <b>${esc(project)}</b> was just deleted${by ? ' by an administrator' : ''}. Its licenses were revoked, unpaid orders cancelled and connect codes removed.`, 'If this was not you, change your password now and contact us.'],
    `${site}/dashboard`, 'Mở dashboard / Open dashboard'),

  passwordChanged: ({ site, when }) => make('Peerova: mật khẩu đã thay đổi / password changed', 'Mật khẩu đã được thay đổi',
    [`Mật khẩu tài khoản của bạn vừa được thay đổi lúc ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC. Các phiên đăng nhập khác đã bị đăng xuất.`, 'Nếu không phải bạn, hãy dùng "Quên mật khẩu" ngay và liên hệ chúng tôi.'],
    ['Your account password was just changed. Other sessions were signed out.', 'If this was not you, use "Forgot password" right away and contact us.'],
    `${site}/forgot`, 'Quên mật khẩu / Forgot password'),

  newLogin: ({ site, when, ip, ua, location }) => make('Peerova: đăng nhập mới / new sign-in', 'Đăng nhập từ thiết bị mới',
    [`Tài khoản của bạn vừa đăng nhập lúc ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC từ IP <b>${esc(ip)}</b>${location ? ` (${esc(location)})` : ''}.`, `Thiết bị: ${esc(String(ua).slice(0, 120))}`, 'Nếu không phải bạn, hãy đổi mật khẩu ngay và đăng xuất mọi thiết bị trong Hồ sơ.'],
    [`Your account just signed in at ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC from IP <b>${esc(ip)}</b>${location ? ` (${esc(location)})` : ''}.`, 'If this was not you, change your password now and sign out all devices from your profile.'],
    `${site}/dashboard#profile`, 'Kiểm tra bảo mật / Review security'),

  twofaChanged: ({ site, enabled, when }) => make(enabled ? 'Peerova: đã bật xác thực 2 lớp / 2FA enabled' : 'Peerova: đã tắt xác thực 2 lớp / 2FA disabled', enabled ? 'Đã bật xác thực 2 lớp' : 'Đã tắt xác thực 2 lớp',
    [`Xác thực 2 lớp (2FA) vừa được ${enabled ? 'bật' : 'tắt'} lúc ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC.`, 'Nếu không phải bạn, hãy đổi mật khẩu ngay.'],
    [`Two-factor authentication was just ${enabled ? 'enabled' : 'disabled'}.`, 'If this was not you, change your password now.'],
    `${site}/dashboard#profile`, 'Mở hồ sơ / Open profile'),

  adminAction: ({ site, actor, action, target, when }) => make(`Peerova admin: ${action}`, 'Thao tác quản trị',
    [`<b>${esc(actor)}</b> vừa thực hiện <code>${esc(action)}</code> trên <code>${esc(target)}</code> lúc ${esc(new Date(when * 1000).toISOString().replace('T', ' ').slice(0, 16))} UTC.`],
    [`<b>${esc(actor)}</b> just performed <code>${esc(action)}</code> on <code>${esc(target)}</code>.`],
    `${site}/admin#audit`, 'Xem nhật ký / View audit log'),

  keyRegenerated: ({ license, site }) => make('Peerova: license key đã được tạo mới / key regenerated', 'License key đã được tạo mới',
    [`Key của license <code>${esc(license.id)}</code> vừa được tạo mới; key cũ đã ngừng hoạt động. Key mới kết thúc bằng <code>…${esc(license.key_hint)}</code>.`, 'Nếu không phải bạn, hãy đổi mật khẩu ngay.'],
    [`The key of license <code>${esc(license.id)}</code> was regenerated; the old key no longer works. The new key ends with <code>…${esc(license.key_hint)}</code>.`, 'If this was not you, change your password now.'],
    `${site}/dashboard`, 'Mở dashboard / Open dashboard'),
};
