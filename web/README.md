# Peerova web — website + máy chủ license

Website song ngữ (VI mặc định / EN) + hệ thống license miễn phí cho Peerova (trước đây tên p2pt): đăng ký, xác minh email, kích hoạt mọi gói với giá 0đ, cấp **lease Ed25519** cho core Rust, dashboard khách hàng và trang quản trị. Các cổng VietQR/SePay/PayOS, Lemon Squeezy được giữ để đối soát thanh toán lịch sử.

- Không framework, **không dependency runtime, không build step**: HTML/CSS/JS thuần + WebCrypto.
- Chạy trên **Cloudflare Pages + Pages Functions + D1**, và chạy y hệt trên **VPS bằng Node ≥ 20** (`server/node-server.mjs`).
- Toàn bộ API nằm trong `src/app.js` → `handle(request, env)` (chỉ dùng Request/Response/WebCrypto chuẩn).
- Hợp đồng với core: `../docs/CONTRACT.md` (key, lease token, API, plans, amendment v2: `spk`, supernode).
- Contract v3 (điểm hẹn, không cần VPS): `POST /api/v1/rdv/poll` (server, ~2 s) và `POST /api/v1/rdv/connect` (client); bảng `rdv_servers`, `rdv_requests`; hết hạn 30 s; rate limit theo IP (poll 60/phút, connect 30/phút; override `RL_RDV_POLL`, `RL_RDV_CONNECT`). IP quan sát: `CF-Connecting-IP` trên Cloudflare; adapter Node dùng địa chỉ socket (chỉ đọc `X-Forwarded-For` khi `TRUST_PROXY=1`).
- Định dạng wire sau đổi tên: license key `PVA-XXXXX-XXXXX-XXXXX-XXXXX` (chỉ chấp nhận tiền tố mới), lease `pvl1.<b64url(payload)>.<b64url(sig)>` (ký trên ASCII `pvl1.<b64url(payload)>`), ticket `pvt_…`, join code `pvj_…`, access token `pva1.…`, server key `pvk_…`, access key `pvak_…`.
- Cookie phiên `peerova_session`, header CSRF `X-Peerova-CSRF: 1`, nội dung chuyển khoản `PEEROVA <mã đơn>`.

## Cấu trúc

```
web/
  schema.sql                 # D1/SQLite: users, sessions, projects, licenses, activations, leases,
                             # orders, payments, telemetry, audit_log, rate_limits, settings,
                             # password_resets, supernodes
  wrangler.toml              # cấu hình Cloudflare Pages (ví dụ)
  src/app.js                 # TOÀN BỘ API (router, auth, lease, thanh toán, admin)
  src/crypto.js              # base64url, PBKDF2, HMAC, Ed25519 (PKCS8 từ seed), lease sign/verify
  src/mail.js                # SMTP client tối giản + MIME (không dependency)
  src/emails.js              # mẫu email song ngữ
  server/smtp-node.mjs       # transport SMTP cho Node (tls/net)
  worker/                    # Cron Worker gửi email nhắc hạn trên Cloudflare
  tools/send-test-mail.mjs   # gửi 1 email thử tới chính SMTP_USER
  src/plans.js               # gói mặc định theo CONTRACT (+ override env PLANS_JSON / admin trong DB)
  functions/api/[[path]].js  # wrapper mỏng cho Pages Functions
  server/node-server.mjs     # adapter Node: static public/ (+ _headers/_redirects) + /api/* → handle
  server/d1-shim.mjs         # D1 shim: node:sqlite (Node ≥ 22.5) hoặc engine in-memory
  server/minisql.mjs         # engine SQL in-memory tối giản (fallback cho Node 20 / test)
  public/                    # trang tĩnh, assets/, brand/, _headers (CSP), _redirects
  tools/keygen.mjs           # tạo khoá ký license mới
  tools/test-vector.json     # vector kiểm thử lease cho phía Rust (v1 + v2 có spk)
  tools/make-test-vector.mjs # sinh lại test-vector.json
  tools/make-brand-svg.mjs   # sinh toàn bộ SVG thương hiệu (logo, wordmark, favicon, OG)
  tools/make-brand-png.mjs   # sinh icon PNG/ICO từ hình học logo (chỉ dùng zlib)
  tools/check-layout.mjs     # lint layout (CSS/HTML) + kiểm tra trình duyệt thật (--browser)
  test/*.test.mjs            # node:test
```

## Chạy thử local

```bash
cd web
node tools/keygen.mjs                 # in LICENSE_SIGNING_KEY + LICENSE_PUBLIC_KEY
LICENSE_SIGNING_KEY=<seed> ADMIN_EMAILS=ban@example.com COOKIE_SECURE=0 \
  node server/node-server.mjs         # http://127.0.0.1:8788
```

`COOKIE_SECURE=0` chỉ dùng khi test bằng http thuần. Đăng ký bằng email nằm trong `ADMIN_EMAILS` để vào `/admin`.

Có thể để biến môi trường trong file `.env` và chạy `node --env-file=.env server/node-server.mjs`.

## Test

```bash
node --test web/test                   # từ thư mục gốc repo (hoặc: cd web && node --test test/)
node web/tools/check-layout.mjs        # lint layout tĩnh
node web/tools/check-layout.mjs --browser   # Node ≥ 22 + Chrome: render 22 trang × 5 độ rộng (360…1440px)
```

Node 20 dùng engine SQL in-memory; Node ≥ 22.5 dùng `node:sqlite` thật (ép in-memory: `PEEROVA_DB=memory`).

## Deploy lên Cloudflare Pages + D1

```bash
cd web
npx wrangler login
npx wrangler d1 create peerova                         # copy database_id vào wrangler.toml
npx wrangler d1 execute peerova --remote --file=schema.sql
npx wrangler pages project create peerova-web --production-branch=main

# secrets (KHÔNG đưa vào wrangler.toml)
node tools/keygen.mjs
npx wrangler pages secret put LICENSE_SIGNING_KEY       # seed b64url 32 byte
npx wrangler pages secret put LICENSE_PUBLIC_KEY        # khuyến nghị (khỏi phải export JWK lúc chạy)
npx wrangler pages secret put PASSWORD_PEPPER           # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler pages secret put TOTP_KEY                  # tương tự (32 byte ngẫu nhiên)
npx wrangler pages secret put PAYOS_CHECKSUM_KEY        # nếu dùng PayOS
npx wrangler pages secret put SEPAY_API_KEY             # nếu dùng SePay
npx wrangler pages secret put LEMONSQUEEZY_WEBHOOK_SECRET

npx wrangler pages deploy public                    # Functions trong functions/ được bundle tự động
```

Sau đó trong dashboard Cloudflare: gắn domain, kiểm tra binding D1 tên `DB`, sửa `[vars]` (ADMIN_EMAILS, BANK_ID…).
Khi schema đổi: chạy lại `wrangler d1 execute … --file=schema.sql` (mọi lệnh đều `IF NOT EXISTS`; cột mới cần `ALTER TABLE` thủ công trên DB cũ).

**Quan trọng:** giữ `LICENSE_SIGNING_KEY` thật bí mật và sao lưu. Public key (`GET /api/v1/pubkey`) được nhúng vào core; đổi seed = mọi lease cũ mất hiệu lực.

### Webhook thanh toán

| Cổng | URL webhook | Xác thực |
|---|---|---|
| SePay | `https://<domain>/api/v1/pay/sepay/webhook` | header `Authorization: Apikey <SEPAY_API_KEY>`; nội dung CK chứa `PEEROVA <mã đơn>` |
| PayOS | `https://<domain>/api/v1/pay/payos/webhook` | HMAC-SHA256 các trường `data` sắp xếp theo khoá, key `PAYOS_CHECKSUM_KEY` |
| Lemon Squeezy | `https://<domain>/api/v1/pay/lemonsqueezy/webhook` | `X-Signature` = hex HMAC-SHA256(raw body, `LEMONSQUEEZY_WEBHOOK_SECRET`); sự kiện `order_created` |

Mọi webhook idempotent (bảng `payments`, khoá `provider:event_id`): gửi lại không gia hạn 2 lần. Admin có thể "Đánh dấu đã trả" thủ công và ghi nhận hoàn tiền.

VietQR là **tuỳ chọn**: đặt `BANK_ID` (mã ngân hàng VietQR, vd `VCB`, `MB`, `TCB`) + `BANK_ACCOUNT` (+ `BANK_ACCOUNT_NAME`) thì đơn VND hiện ảnh QR `https://img.vietqr.io/image/<BANK>-<ACCOUNT>-compact2.png?amount=…&addInfo=PEEROVA%20<mã>`. Đối soát tự động cần SePay (hoặc PayOS). Nếu đặt `PAYOS_CLIENT_ID` + `PAYOS_API_KEY` + `PAYOS_CHECKSUM_KEY`, đơn VND có thêm link thanh toán PayOS.

USD: `LEMONSQUEEZY_CHECKOUT_URL` (một link) hoặc `LEMONSQUEEZY_CHECKOUTS` = JSON `{"indie:1":"https://…","indie:12":"…","studio:1":"…"}`; mã đơn gửi qua `checkout[custom][order_code]`.

## Chuyển sang VPS

```bash
# Node ≥ 22.5 để dùng SQLite bền vững (node:sqlite)
sudo useradd -r -m peerovaweb && sudo mkdir -p /opt/peerova-web && sudo cp -r web/* /opt/peerova-web/
cat > /opt/peerova-web/.env <<'ENV'
PORT=8788
HOST=127.0.0.1
PEEROVA_DB_FILE=/opt/peerova-web/data/peerova.db
TRUST_PROXY=1
LICENSE_SIGNING_KEY=...
LICENSE_PUBLIC_KEY=...
ADMIN_EMAILS=ban@example.com
ENV
```

`/etc/systemd/system/peerova-web.service`:

```ini
[Service]
WorkingDirectory=/opt/peerova-web
ExecStart=/usr/bin/node --env-file=/opt/peerova-web/.env server/node-server.mjs
User=peerovaweb
Restart=always
[Install]
WantedBy=multi-user.target
```

Đặt Caddy/nginx phía trước làm HTTPS (`reverse_proxy 127.0.0.1:8788`), bật `TRUST_PROXY=1` để lấy IP thật từ `X-Forwarded-For` (rate-limit theo IP). Node server tự áp dụng `public/_headers` (CSP…) và `_redirects` giống Cloudflare.
Chuyển dữ liệu từ D1: `npx wrangler d1 export peerova --remote --output=dump.sql` rồi `sqlite3 data/peerova.db < dump.sql`.

## Biến môi trường

| Biến | Bắt buộc | Ý nghĩa |
|---|---|---|
| `DB` | ✓ (binding) | D1 binding (Node: tự tạo) |
| `LICENSE_SIGNING_KEY` | ✓ secret | seed Ed25519 b64url 32 byte |
| `LICENSE_PUBLIC_KEY` | khuyến nghị | public key raw b64url (bỏ qua bước export JWK) |
| `ADMIN_EMAILS` | ✓ | email admin, phân tách dấu phẩy (admin **bắt buộc bật 2FA**, nếu chưa thì API admin trả 404) |
| `RELAY_URL` | | tuỳ chọn: URL gốc của relay dự phòng (vd `https://relay.example.com`). Có giá trị → `rdv/poll` và `rdv/connect` trả thêm `"relay"`, client dùng URL đó; trống = cùng website. Đổi được bất cứ lúc nào, không cần build lại client |
| `PASSWORD_PEPPER` | khuyến nghị, secret | b64url ≥ 32 byte; hash mật khẩu v2 = PBKDF2(HMAC(pepper, mật khẩu)); hash v1 cũ tự nâng cấp khi đăng nhập. **Không bao giờ đổi/mất** (mất = mọi mật khẩu v2 vô hiệu) |
| `TOTP_KEY` | khuyến nghị, secret | b64url; khoá (HKDF → AES-GCM) mã hoá secret 2FA. Không đặt thì dẫn xuất từ `LICENSE_SIGNING_KEY` |
| `COOKIE_SECURE` | | `0` để bỏ cờ Secure (chỉ khi test http) |
| `CONTACT_EMAIL` | | email liên hệ (Enterprise, hoá đơn) |
| `BANK_ID`, `BANK_ACCOUNT`, `BANK_ACCOUNT_NAME` | | VietQR (tuỳ chọn) |
| `SEPAY_API_KEY` | secret | webhook SePay |
| `PAYOS_CHECKSUM_KEY` | secret | webhook PayOS; `PAYOS_CLIENT_ID`, `PAYOS_API_KEY` để tạo link thanh toán |
| `LEMONSQUEEZY_WEBHOOK_SECRET` | secret | webhook Lemon Squeezy |
| `LEMONSQUEEZY_CHECKOUT_URL` / `LEMONSQUEEZY_CHECKOUTS` | | link checkout USD |
| `INVOICE_SELLER_NAME`, `INVOICE_SELLER_ADDRESS`, `INVOICE_SELLER_TAX_ID` | | thông tin người bán trên hoá đơn |
| `PLANS_JSON` | | override giá/giới hạn mặc định (admin còn sửa được trong DB) |
| `PEEROVA_VERSION`, `DOWNLOAD_BASE_URL`, `DOWNLOADS_JSON` | | trang Tải về |
| `RL_LOGIN`, `RL_LOGIN_EMAIL`, `RL_SIGNUP`, `RL_LEASE_IP`, `RL_LEASE_KEY`, `RL_TELEMETRY`, `RL_ORDER` | | rate limit / phút (mặc định 10/10/5/60/20/30/10) |
| `RL_FORGOT`, `RL_FORGOT_EMAIL`, `RL_LOBBY`, `RL_LOBBY_RESOLVE`, `RL_LOBBY_LIST`, `RL_RDV_POLL`, `RL_RDV_CONNECT` | | (mặc định 5/3/30/60/120/60/30) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (secret), `MAIL_FROM`, `MAIL_REPLY_TO`, `SITE_URL` | | email — xem mục Email |
| `PORT`, `HOST`, `PEEROVA_DB_FILE`, `PEEROVA_DB`, `TRUST_PROXY` | | chỉ adapter Node |

## Email (SMTP bằng hộp thư của bạn — không dùng dịch vụ email bên thứ 3)

`src/mail.js` là SMTP client tối giản (TLS 465, STARTTLS 587, AUTH LOGIN → PLAIN, MIME text+HTML, tiêu đề UTF-8). Transport được inject:
Cloudflare dùng `cloudflare:sockets` (`functions/api/[[path]].js`), Node dùng `node:tls`/`node:net` (`server/smtp-node.mjs`). Mật khẩu không bao giờ được log; lỗi đã được che.

| Biến | Ý nghĩa |
|---|---|
| `SMTP_HOST` | vd `smtp.gmail.com`, `smtp.zoho.com`, `smtp.office365.com`, mail cPanel |
| `SMTP_PORT` | `465` (TLS, mặc định) hoặc `587` (STARTTLS) |
| `SMTP_USER` | tài khoản đăng nhập |
| `SMTP_PASS` | **secret** — App Password |
| `MAIL_FROM` | vd `Peerova <no-reply@domain>`; với Gmail phải trùng `SMTP_USER` hoặc alias đã xác minh |
| `MAIL_REPLY_TO` | tuỳ chọn |
| `SITE_URL` | URL website dùng trong link email (bắt buộc cho Cron Worker) |
| `REMINDERS=0` | tắt lịch nhắc hạn trên adapter Node |

**Gmail:** bật xác minh 2 bước → Google Account → *App passwords* → tạo mật khẩu 16 ký tự → đặt làm `SMTP_PASS` (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`).
Gmail giới hạn khoảng **500 email/ngày**; khi chạy thật nên dùng hộp thư theo tên miền (Zoho/Google Workspace/cPanel…) và cấu hình **SPF, DKIM, DMARC** để không vào Spam.

- Local/VPS: đặt vào `web/.dev.vars` (định dạng `KEY=VALUE`, đã gitignore, nên `chmod 600`); biến môi trường thật ghi đè file này. Adapter Node tự đọc file.
- Cloudflare: `npx wrangler pages secret put SMTP_PASS` (và các biến còn lại).
- Kiểm tra thật (gửi **một** email tới chính `SMTP_USER`): `node tools/send-test-mail.mjs`, hoặc nút **Gửi email thử** ở trang Admin.

Email được gửi: quên mật khẩu (`/forgot`, link một lần 30 phút, phản hồi luôn giống nhau — không lộ email nào có tài khoản), chào mừng + thông tin gói miễn phí (chỉ 5 ký tự cuối của key),
xác nhận thanh toán lịch sử + link hoá đơn, nhắc hạn 7/3/1 ngày và hết hạn cho license cũ có thời hạn (chống gửi trùng bằng bảng `sent_notifications`),
cảnh báo bảo mật (đổi mật khẩu, tạo key mới). Không cấu hình SMTP thì mọi tính năng vẫn chạy, chỉ không gửi email.

**Lịch nhắc hạn:** Node chạy mỗi giờ (`setInterval`). Pages Functions không có Cron → deploy Worker nhỏ `web/worker/` (`[triggers] crons = ["17 * * * *"]`,
chung D1 + secrets SMTP): `cd web/worker && npx wrangler deploy`. Admin cũng có nút **Chạy nhắc hạn ngay** (`POST /api/v1/admin/reminders/run`).

## Relay dự phòng (CONTRACT §12)

Chỉ dùng khi mọi đường thẳng thất bại; dữ liệu vẫn mã hoá đầu-cuối, relay chỉ chuyển gói.
- Cloudflare: Worker riêng `web/relay/` (`cd web/relay && npx wrangler deploy`), website gắn binding `RELAY` (xem `wrangler.toml`). Tách riêng để tải relay không ảnh hưởng website.
- Node/VPS: `server/node-server.mjs` tự xử lý WebSocket upgrade tại `/api/v1/relay/<room>` (bộ nhớ trong, không dependency).
- Giới hạn trong `src/relay-limits.js` (dev: 50 MiB / 10 phút mỗi phòng; licensed: không giới hạn byte, 24 h).
- Chuyển relay sang máy khác: đặt `RELAY_URL`; client nhận URL mới qua rendezvous, không cần build lại.
- `rdv/poll` hỗ trợ long-poll `"wait": N` (0..25 s) để giảm số lần gọi.

## Mã kết nối & dịch vụ chia sẻ (CONTRACT §9)

`POST /api/v1/lobby/upsert|close`, `GET /api/v1/lobby/resolve|list|stats` (đường dẫn API giữ nguyên theo CONTRACT). Trang công khai: `/connect` (nhập mã 6 ký tự; `/connect?app=prj_…` = danh sách dịch vụ công khai; `/rooms`, `/play` là bí danh).
Dashboard có tab **Dịch vụ chia sẻ** (tự làm mới 5 giây, biểu đồ 60 phút). CLI: `peerova server --app <id> --share "Demo web" --expose https:443` → `peerova client K7Q2XD --forward tcp:8443=443`.

## Gói mặc định

Từ 28/11/2026, **tất cả gói đều 0đ / $0**, không giới hạn thời gian: Dev 1/3 · Indie 2/200 · Pro 5/1.000 · Studio 15/5.000 · Enterprise 100/10.000 (server/CCU mỗi server). Đã bỏ trial 14 ngày. Xác minh email cấp key Dev miễn phí; người dùng chọn gói khác trong dashboard để kích hoạt ngay, không chuyển khoản/thẻ. Admin vẫn sửa hạn mức và trạng thái sẵn sàng; giá luôn là 0 dù DB hoặc biến môi trường còn giá cũ. Dữ liệu thanh toán lịch sử được giữ nguyên. License miễn phí dùng `expires_at=253402300799`; lease xác thực vẫn có hạn 7 ngày như cũ.

## Bảo mật (tóm tắt)

- 2FA TOTP (RFC 6238, SHA-1, 6 số, 30 s, ±1 bước, chống dùng lại mã), 10 mã khôi phục (lưu băm), khoá 15 phút sau 5 lần sai; bắt buộc với admin.
- Phiên: đổi id mỗi lần đăng nhập/2FA, hết hạn sau 7 ngày không hoạt động / 30 ngày tối đa, danh sách thiết bị + đăng xuất mọi thiết bị; email cảnh báo đăng nhập từ thiết bị/IP mới; email cảnh báo thao tác admin nhạy cảm tới mọi admin.
- CONTRACT §11: điểm hẹn và mã kết nối chỉ phục vụ đầy đủ khi có lease hợp lệ; không có → chế độ dev (3 yêu cầu/phút, phòng riêng ≤ 3 người, mã tra tối đa 10 lần/giờ).

- Mật khẩu PBKDF2-SHA256 100 000 vòng + salt ngẫu nhiên; phiên = token ngẫu nhiên, DB chỉ lưu SHA-256; cookie `HttpOnly; Secure; SameSite=Lax`.
- Chống CSRF: mọi request ghi bằng cookie phải có `Content-Type: application/json` + header `X-Peerova-CSRF: 1` + Origin cùng site.
- License key chỉ lưu SHA-256 (hiện 1 lần; "Tạo key mới" vô hiệu key cũ). Reset mật khẩu bằng link 1 lần do admin tạo.
- Rate limit trong D1 (login/signup/lease/telemetry/order). Audit log cho mọi thao tác admin/thanh toán.
- CSP nghiêm (`script-src 'self'`, không inline script/style), DOM chỉ dùng `textContent`/thuộc tính, không `innerHTML` với dữ liệu người dùng.

## Thương hiệu

`public/brand/`: `logo-mark.svg` (+ `-light`), `logo-horizontal-{dark,light}.svg`, `favicon.svg`, `favicon.ico` (16/32/48), `apple-touch-icon.png`, `icon-192/512.png`, `icon-maskable-512.png`, `og.svg` + `og.png` (1200×630). Hướng dẫn sử dụng: trang `/brand`. Sinh lại: `node tools/make-brand-svg.mjs && node tools/make-brand-png.mjs` (og.png chụp từ og.svg bằng Chrome headless).
