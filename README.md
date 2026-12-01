<p align="center"><img src="web/public/brand/icon-192.png" width="88" alt="Peerova"></p>
<h1 align="center">Peerova</h1>
<p align="center"><b>Direct P2P tunnel &amp; SDK for any service behind NAT.</b><br>Connect directly to web apps, APIs, SSH/RDP, databases, and game servers — zero public open ports, end-to-end encrypted with Noise IK.</p>
<p align="center">
<img alt="Version" src="https://img.shields.io/badge/version-0.1.0-4f46e5">
<img alt="Rust" src="https://img.shields.io/badge/Rust-2021-orange?logo=rust&logoColor=white">
<img alt="Platforms" src="https://img.shields.io/badge/CLI-Windows%20%7C%20Linux%20(static)-0ea5e9">
<img alt="SDK" src="https://img.shields.io/badge/SDK-19%20languages%20%26%20engines-10b981">
<img alt="Encryption" src="https://img.shields.io/badge/crypto-Noise%20IK%20E2E-1e293b">
</p>
<p align="center">
<a href="https://peerova.pages.dev">Website</a> ·
<a href="https://peerova.pages.dev/download">Download</a> ·
<a href="https://peerova.pages.dev/docs">Docs</a> ·
<a href="https://peerova.pages.dev/developers">Developer SDK</a> ·
<a href="https://peerova.pages.dev/connect">Connect Code</a> ·
<a href="https://peerova.pages.dev/pricing">Plans (Free)</a> ·
<a href="README.vi.md">Tiếng Việt</a>
</p>

---

## Highlights

* **Direct path first, automatic fallback:** Sends handshakes concurrently across public IP, IPv6, UPnP/NAT-PMP, NAT hole punching, LAN, and direct TCP fallback. When strict networks (symmetric CGNAT on both ends) block every direct route, Peerova automatically switches to the encrypted fallback relay — still end-to-end encrypted.
* **Dark server — zero open ports:** Unauthenticated packets without a valid ticket are silently dropped; port scanners see nothing.
* **Every TCP & UDP protocol (+ VPN mode):** HTTP/1.1, HTTP/2, HTTPS/TLS (never decrypted), WebSocket/WSS, gRPC, QUIC/HTTP3, SSH, RDP, Postgres/MySQL/Redis, MQTT, VoIP/RTP, and game servers. Virtual LAN (`--vpn`) supports arbitrary IP traffic on Windows and Linux.
* **6-character connect codes:** Publish a service or room (`--app prj_... --share "My Game"`) and share a short code like `K7Q2XD` instead of an IP address or long ticket.
* **C ABI & 19 language/engine bindings:** Single `peerova.h` ABI with native FFI, JNI (`peerova.jar`), and JSON `stdio` sidecar bindings for Unity, Godot 4, Unreal Engine 5, C#, C/C++, Java, Kotlin/Android, Python, Node.js/Electron, Deno, Bun, Go, Dart/Flutter, PHP, Lua/LuaJIT, Ruby, Swift, Rust, and shell.
* **Enterprise controls & offline-resilient licensing:** Ed25519-signed leases bound to machine ID and server public key (stay valid 7 days offline), short-lived per-port access tokens (`peerova token issue`), JSON audit logs (`--audit-log`), 2FA TOTP admin/user security, and all 5 plans free (`Dev`, `Indie`, `Pro`, `Studio`, `Enterprise`).

## Quick start

Download a verified release binary from [peerova.pages.dev/download](https://peerova.pages.dev/download) (Windows x64, Windows Legacy 7/8.1/Server 2012, Linux x64 static) and verify its signature and SHA-256 checksum:

```bash
peerova verify peerova-linux-x86_64.tar.gz
peerova doctor                                              # check IPv6, UPnP/NAT-PMP, NAT type
```

Expose services behind NAT without opening router ports:

```bash
# Server (behind NAT, zero open ports)
peerova keygen                                              # creates server.key (once)
peerova server --license PVA-XXXXX-XXXXX-XXXXX-XXXXX \
  --expose https:443 --expose ssh:22 --expose udp:19132     # prints TICKET pvt_...

# Client (behind NAT)
peerova client <TICKET> --forward tcp:8443=443 --forward tcp:2222=22 --forward udp:19132
# → https://127.0.0.1:8443 · ssh -p 2222 127.0.0.1 · UDP game on 127.0.0.1:19132

peerova ping <TICKET>                                       # measure RTT, jitter, throughput
```

Or publish a 6-character connect code via your project ID from the dashboard:

```bash
peerova server --app prj_xxx --share "Demo Server" --expose tcp:25565
# → Connect code: K7Q2XD
peerova client K7Q2XD --forward tcp:25565
```

Security options: `--private` (omit IP from ticket), `--access-key <ACCESS_KEY>` (enforce signed per-port tokens), `--hide-ip` (Pro+), `--banned banned.txt`, `--vpn --vpn-allow tcp:8888,udp:8888`.

## Screenshots

Captured from an isolated local instance with a synthetic demo account (`demo@peerova.example`).

<p align="center"><img src="docs/images/landing.png" alt="Peerova landing page" width="860"></p>

| Downloads &amp; verified checksums | User Dashboard (Projects &amp; Licenses) |
|---|---|
| <img src="docs/images/download.png" alt="Peerova downloads page"> | <img src="docs/images/dashboard.png" alt="Peerova user dashboard"> |

<p align="center"><img src="docs/images/developers.png" alt="Peerova Developer SDK documentation" width="760"><br><sub>Developer SDK hub covering 19 languages &amp; engines</sub></p>

## Connectivity paths

Peerova races handshakes across every available path concurrently and selects the fastest valid route:

| Path | When used | Notes |
|---|---|---|
| `internet` | Server has a public IP (VPS or bridged modem) | Only one UDP port needs firewall access; dark server drops unauthenticated probes |
| `ipv6` | Both peers have global IPv6 | Direct with no NAT; supported by most fiber ISPs and 4G carriers |
| `mapped` | Router supports UPnP / NAT-PMP with public WAN IP | Requests temporary mapping automatically and cleans up on exit |
| `reflexive` / `punched` | Behind NAT using `--rdv` (website) or `--supernode` | Coordinates hole punching and sequential port prediction (+ birthday punching) |
| `tcp` fallback | Network blocks UDP | Automatically switches to direct TCP after 1.5 s (`--tcp` to force) |
| Encrypted fallback relay | Symmetric CGNAT on both ends blocks direct paths | Forwards only end-to-end encrypted packets; switches back to direct when possible |
| `lan` | Same local network | Automatic local discovery |

### Measured NAT-lab &amp; transport benchmarks

| Scenario / Benchmark | Result | Notes |
|---|---|---|
| Home router ↔ Home Wi-Fi (`cone ↔ cone`) | ✅ ≈ 0.3 s | `scripts/nat-lab.sh` |
| Home router ↔ 4G/strict NAT (`cone ↔ symmetric`) | ✅ ≈ 1.7 s | Birthday punching |
| Carrier NAT ↔ Carrier NAT (`CGNAT ↔ CGNAT`, RFC 7422 port blocks) | ✅ ≈ 3–8 s | Dual-sided birthday punching in port window |
| Website rendezvous (`LAB_MODE=rdv scripts/nat-lab.sh`) | ✅ 4/4 `cone↔cone` (≈ 1.8 s), 4/4 `cone↔sym`, 3/4 `sym↔cone` | Symmetric↔symmetric uses encrypted fallback relay |
| Ping under full link saturation (1 MB/s, 40 ms base) | 52 ms (+12 ms) at 95% bandwidth | Delay-based congestion control |
| 10% / 30% packet loss | 100% reliable data integrity | Independent streams, no head-of-line blocking |
| Loopback throughput / datagram ping | UDP 982 Mbit/s · 0.34 ms — TCP fallback 751 Mbit/s · 0.5 ms | `scripts/vps-test.sh user@host` for live VPS testing |

## Developer SDK

All 19 language/engine packages share the single C ABI in [`crates/peerova-ffi/include/peerova.h`](crates/peerova-ffi/include/peerova.h) (plus JNI `peerova.jar` and JSON-lines `peerova stdio` sidecar):

| Category | Platforms |
|---|---|
| **Game engines** | [Unity](bindings/unity) (`com.peerova.sdk`) · [Godot 4](bindings/godot) (`addons/peerova`) · [Unreal Engine 5](bindings/unreal) (`UPeerovaSubsystem`) |
| **Desktop / Systems** | [C / C++](bindings/c) · [C# / .NET](bindings/csharp) · [Go](bindings/go) · [Rust](bindings/rust) · [Swift](bindings/swift) |
| **JVM / Mobile** | [Java](bindings/java) (`peerova.jar`) · [Kotlin / Android](bindings/kotlin-android) · [Dart / Flutter](bindings/dart) |
| **Scripting / Web** | [Python](bindings/python) · [Node.js / Electron](bindings/nodejs) · [Deno](bindings/deno) · [Bun](bindings/bun) · [PHP](bindings/php) · [Lua / LuaJIT](bindings/lua) · [Ruby](bindings/ruby) · [stdio (any language)](bindings/stdio) |

Full integration guide: [`bindings/DEVELOPER-GUIDE.md`](bindings/DEVELOPER-GUIDE.md) or [peerova.pages.dev/developers](https://peerova.pages.dev/developers).

## Plans (Free)

All five plans on [peerova.pages.dev/pricing](https://peerova.pages.dev/pricing) are free (`0`) with no expiry after email verification:

| Plan | Servers | Concurrent connections (CCU / server) | Highlights |
|---|---|---|---|
| **Dev** | 1 | 3 | Free starter key on email verification |
| **Indie** | 2 | 200 | Player IP banning, VPN mode |
| **Pro** | 5 | 1,000 | `--hide-ip` anti-DDoS, player banning, VPN mode |
| **Studio** | 15 | 5,000 | `--hide-ip`, player banning, VPN mode |
| **Enterprise** | 100 | 10,000 | Self-hosted license authority, per-port SSO access tokens, SIEM JSON audit log |

## Build &amp; test from source

Requirements: Rust 2021 (`stable` + `nightly` for Windows legacy), `x86_64-w64-mingw32-gcc` (Windows cross-build), JDK 8+ (Java SDK), Node.js ≥ 20, Python 3.

```bash
# Build CLI + FFI shared library
cargo build --release
cargo test --release --workspace    # 90 Rust tests

# Build production release packages (Windows, Windows Legacy, Linux static, 16 SDK zips)
# Requires scripts/release.env + ~/.config/peerova/{authority.pub,release.pub,release.seed}
bash scripts/build-release.sh

# Web authority, API & browser checks
node --test web/test/*.test.mjs     # 134 tests
node web/tools/check-disclosure.mjs
node web/tools/check-layout.mjs
```

## Project structure

| Path | Purpose |
|---|---|
| [`crates/peerova-core`](crates/peerova-core/src) | Noise IK crypto, transport &amp; congestion control, NAT traversal, license verification, tickets, virtual LAN |
| [`crates/peerova-cli`](crates/peerova-cli/src/main.rs) | `peerova` CLI (`doctor`, `keygen`, `server`, `client`, `token`, `ping`, `verify`, `stdio`) |
| [`crates/peerova-ffi`](crates/peerova-ffi) | C ABI library (`libpeerova.so` / `peerova.dll`) + [`peerova.h`](crates/peerova-ffi/include/peerova.h) |
| [`bindings/`](bindings) | 19 language and game-engine SDK bindings + [`DEVELOPER-GUIDE.md`](bindings/DEVELOPER-GUIDE.md) |
| [`web/`](web) | Bilingual website, license authority, rendezvous, relay Durable Object, cron worker, Node adapter |
| [`deploy/`](deploy) | `install-windows.ps1`, `peerova.service` (systemd), `peerova.example.json` |
| [`docs/`](docs) | [`CONTRACT.md`](docs/CONTRACT.md), [`COMPARISON.md`](docs/COMPARISON.md), [`ENTERPRISE.md`](docs/ENTERPRISE.md), [`SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md) |
| [`scripts/`](scripts) | `build-release.sh`, `package-downloads.py`, `release.sh`, `nat-lab.sh`, `vps-test.sh` |
