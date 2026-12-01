<p align="center"><img src="web/public/brand/icon-192.png" width="88" alt="Peerova"></p>
<h1 align="center">Peerova</h1>
<p align="center"><b>Tunnel P2P trực tiếp &amp; SDK cho mọi dịch vụ sau NAT.</b><br>Kết nối thẳng tới web app, API, SSH/RDP, database và máy chủ game — không cần mở port công khai, mã hoá đầu-cuối Noise IK.</p>
<p align="center">
<img alt="Version" src="https://img.shields.io/badge/version-0.1.0-4f46e5">
<img alt="Rust" src="https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white">
<img alt="Platforms" src="https://img.shields.io/badge/CLI-Windows%20%7C%20Linux%20(static)-0ea5e9">
<img alt="SDK" src="https://img.shields.io/badge/SDK-19%20ng%C3%B4n%20ng%E1%BB%AF%20%26%20engine-10b981">
<img alt="Encryption" src="https://img.shields.io/badge/crypto-Noise%20IK%20E2E-1e293b">
</p>
<p align="center">
<a href="https://peerova.pages.dev">Website</a> ·
<a href="https://peerova.pages.dev/download">Tải về</a> ·
<a href="https://peerova.pages.dev/docs">Tài liệu</a> ·
<a href="https://peerova.pages.dev/developers">SDK Lập trình viên</a> ·
<a href="https://peerova.pages.dev/connect">Mã kết nối</a> ·
<a href="https://peerova.pages.dev/pricing">Gói miễn phí</a> ·
<a href="README.md">English</a>
</p>

---

## Điểm nổi bật

* **Ưu tiên đường thẳng, tự dự phòng khi cần:** Gửi bắt tay song song qua IP public, IPv6, UPnP/NAT-PMP, đục lỗ NAT, LAN và TCP trực tiếp. Khi mạng quá chặt (symmetric CGNAT ở cả hai đầu) chặn mọi đường thẳng, Peerova tự chuyển sang đường dự phòng — vẫn mã hoá đầu-cuối.
* **Dark server — 0 cổng mở công khai:** Gói tin chưa xác thực thiếu ticket bị bỏ qua im lặng; máy quét cổng không thấy gì.
* **Hỗ trợ mọi giao thức TCP/UDP (+ chế độ VPN):** HTTP/1.1, HTTP/2, HTTPS/TLS (không giải mã), WebSocket/WSS, gRPC, QUIC/HTTP3, SSH, RDP, Postgres/MySQL/Redis, MQTT, VoIP/RTP và game server. Chế độ mạng riêng ảo (`--vpn`) hỗ trợ mọi gói IP trên Windows và Linux.
* **Mã kết nối 6 ký tự:** Công bố dịch vụ/phòng game (`--app prj_... --share "Tên phòng"`) và chia sẻ mã ngắn kiểu `K7Q2XD` thay cho địa chỉ IP hay ticket dài.
* **C ABI &amp; 19 binding ngôn ngữ/engine:** Dùng chung một C ABI `peerova.h` qua native FFI, JNI (`peerova.jar`) hoặc sidecar `stdio` JSON cho Unity, Godot 4, Unreal Engine 5, C#, C/C++, Java, Kotlin/Android, Python, Node.js/Electron, Deno, Bun, Go, Dart/Flutter, PHP, Lua/LuaJIT, Ruby, Swift, Rust và shell.
* **Bảo mật doanh nghiệp &amp; license bền bỉ khi mất mạng:** Lease ký Ed25519 gắn với machine ID và public key server (chạy offline 7 ngày), access token ngắn hạn theo port (`peerova token issue`), audit log JSON (`--audit-log`), xác thực 2FA TOTP, và cả 5 gói đều miễn phí (`Dev`, `Indie`, `Pro`, `Studio`, `Enterprise`).

## Bắt đầu nhanh

Tải bản build đã ký số tại [peerova.pages.dev/download](https://peerova.pages.dev/download) (Windows x64, Windows Legacy 7/8.1/Server 2012, Linux x64 static) rồi kiểm tra chữ ký và mã SHA-256:

```bash
peerova verify peerova-linux-x86_64.tar.gz
peerova doctor                                              # kiểm tra IPv6, UPnP/NAT-PMP, loại NAT
```

Chia sẻ dịch vụ sau NAT không cần mở port router:

```bash
# Máy chủ (sau NAT, không mở port)
peerova keygen                                              # tạo server.key (một lần)
peerova server --license PVA-XXXXX-XXXXX-XXXXX-XXXXX \
  --expose https:443 --expose ssh:22 --expose udp:19132     # in TICKET pvt_...

# Máy client (sau NAT)
peerova client <TICKET> --forward tcp:8443=443 --forward tcp:2222=22 --forward udp:19132
# → https://127.0.0.1:8443 · ssh -p 2222 127.0.0.1 · app UDP trỏ 127.0.0.1:19132

peerova ping <TICKET>                                       # đo RTT, jitter, băng thông
```

Hoặc chia sẻ bằng mã kết nối 6 ký tự từ Project ID trong dashboard:

```bash
peerova server --app prj_xxx --share "Demo Server" --expose tcp:25565
# → Mã kết nối: K7Q2XD
peerova client K7Q2XD --forward tcp:25565
```

Tuỳ chọn bảo mật: `--private` (ẩn IP khỏi ticket), `--access-key <ACCESS_KEY>` (bắt buộc token ký theo port), `--hide-ip` (từ Pro trở lên), `--banned banned.txt`, `--vpn --vpn-allow tcp:8888,udp:8888`.

## Ảnh chụp giao diện

Chụp từ bản chạy cục bộ độc lập với tài khoản demo (`demo@peerova.example`).

<p align="center"><img src="docs/images/landing.png" alt="Trang chủ Peerova" width="860"></p>

| Trang tải về &amp; đối chiếu SHA-256 | Dashboard quản lý (Dự án &amp; License) |
|---|---|
| <img src="docs/images/download.png" alt="Trang tải Peerova"> | <img src="docs/images/dashboard.png" alt="Dashboard Peerova"> |

<p align="center"><img src="docs/images/developers.png" alt="Tài liệu SDK lập trình viên" width="760"><br><sub>Trung tâm tài liệu SDK cho 19 ngôn ngữ &amp; game engine</sub></p>

## Các đường kết nối

Peerova gửi bắt tay song song tới mọi đường khả dụng và chọn đường nhanh nhất:

| Đường | Khi nào dùng | Ghi chú |
|---|---|---|
| `internet` | Server có IP public (VPS hoặc modem bridge) | Chỉ cần mở 1 port UDP trên firewall; dark server bỏ qua gói lạ |
| `ipv6` | Cả hai máy có IPv6 global | Đi thẳng không qua NAT; đa số mạng cáp quang và 4G đã hỗ trợ |
| `mapped` | Router hỗ trợ UPnP / NAT-PMP với IP WAN public | Tự xin mapping tạm thời và gỡ khi tắt |
| `reflexive` / `punched` | Sau NAT qua `--rdv` (website) hoặc `--supernode` | Điều phối đục lỗ NAT + dự đoán port tuần tự (+ birthday punching) |
| `tcp` fallback | Mạng chặn UDP | Tự chuyển sang TCP trực tiếp sau 1.5 s (`--tcp` để ép) |
| Đường dự phòng mã hoá | Symmetric CGNAT ở cả hai phía chặn đường thẳng | Chỉ chuyển gói đã mã hoá đầu-cuối; tự quay lại đường thẳng khi có thể |
| `lan` | Cùng mạng LAN | Tự động nhận diện nội bộ |

### Kết quả lab NAT &amp; hiệu năng đo đạc

| Kịch bản / Phép đo | Kết quả | Ghi chú |
|---|---|---|
| Router gia đình ↔ Wi-Fi gia đình (`cone ↔ cone`) | ✅ ≈ 0,3 s | `scripts/nat-lab.sh` |
| Router gia đình ↔ 4G/NAT khó (`cone ↔ symmetric`) | ✅ ≈ 1,7 s | Birthday punching |
| NAT nhà mạng ↔ NAT nhà mạng (`CGNAT ↔ CGNAT`, khối port RFC 7422) | ✅ ≈ 3–8 s | Birthday hai phía trong cửa sổ port |
| Điểm hẹn website (`LAB_MODE=rdv scripts/nat-lab.sh`) | ✅ 4/4 `cone↔cone` (≈ 1,8 s), 4/4 `cone↔sym`, 3/4 `sym↔cone` | `sym↔sym` tự chuyển đường dự phòng mã hoá |
| Ping khi ép kín đường truyền (1 MB/s, base 40 ms) | 52 ms (+12 ms), dùng 95% băng thông | Kiểm soát tắc nghẽn theo độ trễ |
| Mất 10% / 30% gói | Dữ liệu đúng 100% | Stream độc lập, không head-of-line blocking |
| Throughput / ping (loopback) | UDP 982 Mbit/s · 0.34 ms — TCP fallback 751 Mbit/s · 0.5 ms | Chạy `scripts/vps-test.sh user@host` trên VPS thật |

## SDK cho lập trình viên

Cả 19 gói ngôn ngữ/engine dùng chung một C ABI tại [`crates/peerova-ffi/include/peerova.h`](crates/peerova-ffi/include/peerova.h) (kèm JNI `peerova.jar` và sidecar `peerova stdio`):

| Nhóm | Nền tảng |
|---|---|
| **Game engine** | [Unity](bindings/unity) (`com.peerova.sdk`) · [Godot 4](bindings/godot) (`addons/peerova`) · [Unreal Engine 5](bindings/unreal) (`UPeerovaSubsystem`) |
| **Desktop / Hệ thống** | [C / C++](bindings/c) · [C# / .NET](bindings/csharp) · [Go](bindings/go) · [Rust](bindings/rust) · [Swift](bindings/swift) |
| **JVM / Di động** | [Java](bindings/java) (`peerova.jar`) · [Kotlin / Android](bindings/kotlin-android) · [Dart / Flutter](bindings/dart) |
| **Script / Web** | [Python](bindings/python) · [Node.js / Electron](bindings/nodejs) · [Deno](bindings/deno) · [Bun](bindings/bun) · [PHP](bindings/php) · [Lua / LuaJIT](bindings/lua) · [Ruby](bindings/ruby) · [stdio (mọi ngôn ngữ)](bindings/stdio) |

Hướng dẫn tích hợp đầy đủ: [`bindings/DEVELOPER-GUIDE.md`](bindings/DEVELOPER-GUIDE.md) hoặc [peerova.pages.dev/developers](https://peerova.pages.dev/developers).

## Bảng gói (Miễn phí)

Cả 5 gói trên [peerova.pages.dev/pricing](https://peerova.pages.dev/pricing) đều miễn phí (`0đ`), không giới hạn thời gian sau khi xác minh email:

| Gói | Số server | Kết nối đồng thời (CCU / server) | Quyền lợi nổi bật |
|---|---|---|---|
| **Dev** | 1 | 3 | Cấp sẵn khi xác minh email |
| **Indie** | 2 | 200 | Cấm người chơi theo địa chỉ, chế độ VPN |
| **Pro** | 5 | 1.000 | `--hide-ip` chống DDoS, cấm theo địa chỉ, chế độ VPN |
| **Studio** | 15 | 5.000 | `--hide-ip`, cấm theo địa chỉ, chế độ VPN |
| **Enterprise** | 100 | 10.000 | Tự host license authority, token SSO theo port, audit log SIEM |

## Build &amp; kiểm thử từ mã nguồn

Yêu cầu: Rust 2021 (`stable` + `nightly` cho bản Windows legacy), `x86_64-w64-mingw32-gcc` (cross-build Windows), JDK 8+ (Java SDK), Node.js ≥ 20, Python 3.

```bash
# Build CLI + thư viện FFI
cargo build --release
cargo test --release --workspace    # 90 test Rust

# Đóng gói bản phát hành production (Windows, Windows Legacy, Linux static, 16 gói SDK)
# Cần scripts/release.env + ~/.config/peerova/{authority.pub,release.pub,release.seed}
bash scripts/build-release.sh

# Kiểm thử web, bảo mật lộ thông tin & giao diện
node --test web/test/*.test.mjs     # 134 test
node web/tools/check-disclosure.mjs
node web/tools/check-layout.mjs
```

## Cấu trúc thư mục

| Thư mục | Nội dung |
|---|---|
| [`crates/peerova-core`](crates/peerova-core/src) | Mã hoá Noise IK, transport &amp; kiểm soát tắc nghẽn, đục lỗ NAT, license, ticket, VPN |
| [`crates/peerova-cli`](crates/peerova-cli/src/main.rs) | Lệnh `peerova` (`doctor`, `keygen`, `server`, `client`, `token`, `ping`, `verify`, `stdio`) |
| [`crates/peerova-ffi`](crates/peerova-ffi) | Thư viện C ABI (`libpeerova.so` / `peerova.dll`) + [`peerova.h`](crates/peerova-ffi/include/peerova.h) |
| [`bindings/`](bindings) | 19 SDK cho ngôn ngữ &amp; game engine + [`DEVELOPER-GUIDE.md`](bindings/DEVELOPER-GUIDE.md) |
| [`web/`](web) | Website song ngữ, license authority, điểm hẹn rdv, relay Durable Object, cron worker, Node adapter |
| [`deploy/`](deploy) | `install-windows.ps1`, `peerova.service` (systemd), `peerova.example.json` |
| [`docs/`](docs) | [`CONTRACT.md`](docs/CONTRACT.md), [`COMPARISON.md`](docs/COMPARISON.md), [`ENTERPRISE.md`](docs/ENTERPRISE.md), [`SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md) |
| [`scripts/`](scripts) | `build-release.sh`, `package-downloads.py`, `release.sh`, `nat-lab.sh`, `vps-test.sh` |
