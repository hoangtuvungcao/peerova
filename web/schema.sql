-- Peerova license authority schema (Cloudflare D1 / SQLite).
-- Apply: npx wrangler d1 execute Peerova --remote --file=schema.sql
-- All timestamps are unix seconds. Money: VND in dong, USD in cents.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  pw_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_login INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,               -- SHA-256(cookie token), token itself never stored
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  ua TEXT NOT NULL DEFAULT '',
  last_seen INTEGER NOT NULL DEFAULT 0   -- idle timeout (7 days); expires_at = absolute lifetime (30 days)
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,               -- lic_xxx (lease "lid")
  project_id TEXT NOT NULL,          -- prj_xxx (lease "pid")
  user_id TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,     -- SHA-256 hex of the normalised key; plaintext key shown once
  key_hint TEXT NOT NULL DEFAULT '', -- last 5 chars for display
  plan TEXT NOT NULL,
  srv INTEGER NOT NULL,
  ccu INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active | revoked
  expires_at INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);
CREATE INDEX IF NOT EXISTS idx_licenses_project ON licenses(project_id);

CREATE TABLE IF NOT EXISTS activations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL,
  mid TEXT NOT NULL,
  hostname TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  ccu INTEGER NOT NULL DEFAULT 0,
  last_telemetry INTEGER NOT NULL DEFAULT 0,
  UNIQUE (license_id, mid)
);
CREATE INDEX IF NOT EXISTS idx_activations_seen ON activations(last_seen);

CREATE TABLE IF NOT EXISTS leases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL,
  mid TEXT NOT NULL,
  iat INTEGER NOT NULL,
  exp INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_leases_license ON leases(license_id, iat);

CREATE TABLE IF NOT EXISTS orders (
  code TEXT PRIMARY KEY,             -- numeric order code, used in transfer content "PEEROVA <code>"
  user_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  months INTEGER NOT NULL,
  currency TEXT NOT NULL,            -- VND | USD
  amount INTEGER NOT NULL,           -- VND dong or USD cents
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | cancelled | refunded
  provider TEXT NOT NULL DEFAULT '',
  provider_ref TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  paid_at INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''      -- admin note (manual payment, refund reason...)
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);

-- Every webhook event (deduplicated by provider + event id => idempotent replays).
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,               -- "<provider>:<event id>"
  provider TEXT NOT NULL,
  order_code TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',   -- applied | unmatched | underpaid | already_paid | ignored
  raw TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL,
  mid TEXT NOT NULL,
  ts INTEGER NOT NULL,
  ccu INTEGER NOT NULL DEFAULT 0,
  c_ipv6 INTEGER NOT NULL DEFAULT 0,
  c_mapped INTEGER NOT NULL DEFAULT 0,
  c_punched INTEGER NOT NULL DEFAULT 0,
  c_lan INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry(ts);
CREATE INDEX IF NOT EXISTS idx_telemetry_license ON telemetry(license_id, ts);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL DEFAULT '',    -- email, or "system:<provider>"
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);

-- Fixed-window rate limiting (one row per bucket+subject).
CREATE TABLE IF NOT EXISTS rate_limits (
  k TEXT PRIMARY KEY,
  win INTEGER NOT NULL,
  n INTEGER NOT NULL
);

-- Admin-editable settings (e.g. k='plans' -> JSON overriding CONTRACT plan defaults).
CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Admin-editable key/value settings with author (payment settings: k = 'pay.<method>.<field>').
-- Secret values are stored as 'enc:v1.<iv>.<ciphertext>' (AES-GCM, key via HKDF from TOTP_KEY).
CREATE TABLE IF NOT EXISTS app_settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL DEFAULT ''
);

-- One-time password reset links (generated by an admin; token hash only).
CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,               -- SHA-256(token)
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Email verification: a user is verified once a row exists here. Required to become admin, start a trial or buy.
CREATE TABLE IF NOT EXISTS email_verified (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,               -- the address that was verified (a changed email must be verified again)
  verified_at INTEGER NOT NULL
);
-- One-time verification links (token hash only, 24 h).
CREATE TABLE IF NOT EXISTS email_tokens (
  id TEXT PRIMARY KEY,               -- SHA-256(token)
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Contract v2: servers that announced themselves as supernodes (one row per license + machine).
CREATE TABLE IF NOT EXISTS supernodes (
  license_id TEXT NOT NULL,
  mid TEXT NOT NULL,
  addr TEXT NOT NULL,                -- "ip:port" or "[ipv6]:port"
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (license_id, mid)
);
CREATE INDEX IF NOT EXISTS idx_supernodes_seen ON supernodes(last_seen);

-- Contract v3: website as rendezvous (addresses only; data always flows peer-to-peer).
CREATE TABLE IF NOT EXISTS rdv_servers (
  sid TEXT PRIMARY KEY,              -- b64url 32-byte server static public key
  ip TEXT NOT NULL,                  -- public IP as observed by the website
  port INTEGER NOT NULL,             -- server local UDP port
  lan TEXT NOT NULL DEFAULT '[]',    -- JSON array of "ip:port"
  v6 TEXT NOT NULL DEFAULT '[]',     -- JSON array of "[v6]:port"
  tcp INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL                -- last poll (expires after 30 s)
);
CREATE INDEX IF NOT EXISTS idx_rdv_servers_ts ON rdv_servers(ts);

-- Rendezvous sid binding (CONTRACT §8/§11): a sid polled with a licensed lease whose spk == sid
-- belongs to that license for 24 h; unlicensed pollers of a sid are bound by a short-lived poll token.
CREATE TABLE IF NOT EXISTS rdv_bind (
  sid TEXT PRIMARY KEY,
  lid TEXT NOT NULL DEFAULT '',      -- license that last proved ownership (lease spk == sid)
  owner_ts INTEGER NOT NULL DEFAULT 0,
  tok_hash TEXT NOT NULL DEFAULT '', -- sha256 of the dev poll token
  tok_ts INTEGER NOT NULL DEFAULT 0  -- last poll that used / received the token
);

CREATE TABLE IF NOT EXISTS rdv_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sid TEXT NOT NULL,
  session TEXT NOT NULL,             -- hex u64 chosen by the client
  ip TEXT NOT NULL,
  port INTEGER NOT NULL,
  lan TEXT NOT NULL DEFAULT '[]',
  v6 TEXT NOT NULL DEFAULT '[]',
  ts INTEGER NOT NULL,               -- expires after 30 s; delivered once
  x TEXT NOT NULL DEFAULT ''         -- JSON extras: punch_at (ms) + NAT hints. Existing DBs:
                                     --   ALTER TABLE rdv_requests ADD COLUMN x TEXT NOT NULL DEFAULT '';
);
CREATE INDEX IF NOT EXISTS idx_rdv_requests_sid ON rdv_requests(sid, id);

-- Contract v4: lobbies / connect codes (public metadata only; data stays peer-to-peer).
CREATE TABLE IF NOT EXISTS lobbies (
  code TEXT PRIMARY KEY,             -- 6 chars, alphabet ABCDEFGHJKLMNPQRSTUVWXYZ23456789
  app TEXT NOT NULL,                 -- project id (public app id)
  ticket TEXT NOT NULL,              -- pvt_... (returned only by resolve)
  name TEXT NOT NULL DEFAULT '',
  public INTEGER NOT NULL DEFAULT 0,
  players INTEGER NOT NULL DEFAULT 0,
  max INTEGER NOT NULL DEFAULT 0,
  dev INTEGER NOT NULL DEFAULT 0,    -- 1 = announced without a valid lease (CONTRACT §11 dev mode)
  mode TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',   -- JSON array
  secret_hash TEXT NOT NULL,         -- SHA-256(owner secret)
  ip TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  ts INTEGER NOT NULL                -- last heartbeat (expires after 45 s)
);
CREATE INDEX IF NOT EXISTS idx_lobbies_app ON lobbies(app, ts);
CREATE INDEX IF NOT EXISTS idx_lobbies_secret ON lobbies(secret_hash);

-- Per-minute total of players per app (dashboard sparkline), kept 24 h.
CREATE TABLE IF NOT EXISTS lobby_samples (
  app TEXT NOT NULL,
  minute INTEGER NOT NULL,
  players INTEGER NOT NULL,
  lobbies INTEGER NOT NULL,
  PRIMARY KEY (app, minute)
);

-- Idempotency for scheduled/notification emails (e.g. "<license>:exp7:<expires_at>").
CREATE TABLE IF NOT EXISTS sent_notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- TOTP 2FA (secret encrypted with AES-GCM; recovery codes stored as SHA-256 hashes).
CREATE TABLE IF NOT EXISTS user_totp (
  user_id TEXT PRIMARY KEY,
  secret_enc TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  last_step INTEGER NOT NULL DEFAULT -1,  -- replay protection
  recovery TEXT NOT NULL DEFAULT '[]',    -- JSON array of SHA-256 hex
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  enabled_at INTEGER NOT NULL DEFAULT 0
);

-- Pending second login step (token hash only; 5 minutes).
CREATE TABLE IF NOT EXISTS login_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Devices (IP + user agent fingerprint) a user has signed in from, for new-sign-in alerts.
CREATE TABLE IF NOT EXISTS known_devices (
  user_id TEXT NOT NULL,
  fp TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  PRIMARY KEY (user_id, fp)
);
