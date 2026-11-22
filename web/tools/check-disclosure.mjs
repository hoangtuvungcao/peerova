#!/usr/bin/env node
// Public-information audit: scans everything under public/ for implementation / internal details.
//   node tools/check-disclosure.mjs      (also run by test/disclosure.test.mjs)
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');

// [label, regex, appliesTo(file) => bool]
const ANY = () => true;
const PAGES = (f) => /\.(html|txt|json|webmanifest)$/.test(f) || f.endsWith('_headers') || f.endsWith('_redirects');
export const DENY = [
  ['Rust', /\brust\b/i, ANY], ['cargo', /\bcargo\b/i, ANY], ['crate', /\bcrates?\b/i, ANY],
  ['Cloudflare', /cloudflare/i, ANY], ['Durable Object', /durable\s*objects?/i, ANY], ['relay controls', /--no-relay\b|--relay\b|peerova\s+relay\b|"relay"\s*:|self-host(?:ed|ing)?\s+(?:a\s+)?relay|tự host (?:đường dự phòng|relay)/i, ANY],
  ['relay server wording', /relay server of ours|máy chủ relay của chúng tôi|our relay/i, ANY], ['Pages Functions', /pages\s+functions|pages\.dev/i, ANY], ['Workers', /(?<!--)\bworkers?\b(?!\s*thread)/i, PAGES] /* the `--workers N` CLI option is allowed */,
  ['D1', /\bD1\b/, ANY], ['wrangler', /wrangler/i, ANY], ['Node runtime', /\bnode:(?:sqlite|fs|net|tls|http|crypto|test)\b|\bnode(?:\.js)?\s*(?:≥|>=)\s*2\d|node[- ]adapter|node-server/i, ANY],
  ['sqlite', /sqlite/i, ANY], ['npm', /\bnpm\b/i, ANY], ['build from source', /build (?:from|từ) source|cargo build/i, ANY],
  ['repository link', /github\.com|gitlab\.com|\brepo(?:sitory)?\b/i, ANY],
  ['internal files', /\.md\b|\.rs\b|crates\/|\bdocs\/|\bweb\/(?!socket)|bindings\//i, ANY],
  ['env names', /\bSMTP_[A-Z]+|\bLICENSE_(?:SIGNING|PUBLIC)_KEY|\bPEEROVA_(?:DB|DB_FILE|VERSION|BIN|SITE)\b|\bADMIN_EMAILS\b|\bSITE_URL\b|\bRL_[A-Z_]+/, ANY],
  ['wire internals', /\bpvl1\b|\bspk\b|\bpvk_|\bpvak_|\bpva1\./i, ANY],
  ['anti-crack', /anti-?crack|chống crack/i, ANY],
  ['internal endpoints', /\/api\/v1\//, PAGES],
  ['broken placeholder', /Sắp có|Coming soon/i, ANY],
  ['no-relay slogan', /không relay|\bno relays?\b|zero relay|relay-free|không qua relay|không có relay|without a relay|there is no relay|hay relay\b/i, ANY],
  ['jargon', /head-of-line|\bL3\b|raw IP|roadmap|đang phát triển|in development|cần root|needs root|requires root|\bsudo\b|birthday|hole[- ]punch|symmetric|đối xứng|\bSTUN\b|port prediction|low[- ]TTL|TTL thấp|\bNoise\b|X25519|ChaCha|Ed25519|sidecar|\blease\b|UPnP-IGD/i, ANY],
  ['internal flags', /--(?:tcp|no-tcp|no-map|rdv|rendezvous|supernode[\w-]*|no-auto-supernode|ticket-file|bind|reconnect|site|max-ccu|token|private)\b|peerova (?:ping|stdio|lease-info|ticket merge)\b/i, ANY],
  ['version in chrome', /\bv\d+\.\d+\.\d+\b|\b0\.2\.0\b/, ANY],
];
// Developer docs (/developers/**, generated from the SDK Markdown) legitimately document a few developer-facing
// items that customer pages must not mention. Only these exact patterns are removed before the deny-list runs there;
// everything else (hosting, relay controls, crypto/NAT jargon, other internal flags, repo links, versions…) stays blocked.
export const DEV_ALLOW = [
  /peerova\.sdk\/go@v0\.0\.0/g, // local Go module (used with go mod replace)
  /\bnpm\b/gi,                                            // npm install / npm test in Node.js samples
  /\bnode:(?:fs|path|os|net|child_process|test|crypto|readline|events|timers)\b/g, // Node.js imports in code samples
  /\bworkers?\b/gi,                                       // worker threads / PHP workers (not hosting)
  /\bPEEROVA_BIN\b/g,                                     // documented env var: path of the peerova binary
  /\bpeerova stdio\b/g, /\bsidecars?\b/gi,               // the stdio binding (separate process driven over JSON)
  /--reconnect\b/g, /--token\b/g, /--bind\b/g,             // documented `peerova client` options
  /--ticket-file\b/g, /\bpeerova ticket merge\b/g,         // documented ticket hand-off for games (DEVELOPER-GUIDE §2)
  /\b(?:[\w.-]+\/)*(?:README|PROTOCOL)\.md\b/g,           // files shipped inside the SDK zip
  /--private\b/g,                                        // documented server option (drop IPs from the ticket)
  /\bsudo\b/g,                                           // Linux permission for the private-network mode
  /@types\/node\s*≥\s*\d+/g,                              // TypeScript dev dependency
  /Composer \((?:repository dạng path|path repository)\)/g, /"repositories"/g, // Composer install instructions
  /\/api\/v1\/lobby\/list\b/g,                          // public service-list API for games
  /\bbindings\/(?:[a-z-]+\/?)?/g,                              // folder layout inside the SDK zip
];
const isDev = (rel) => /^developers(?:\.html$|\/)/.test(rel);

// "supernode" may appear only in the single Enterprise line of the docs (VI + EN = 2 occurrences).
const SUPERNODE_MAX = {};

function walk(d) { return readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; }); }

export function scanPublic() {
  const hits = [];
  for (const file of walk(PUB)) {
    const rel = path.relative(PUB, file);
    if (!/\.(html|js|css|json|txt|webmanifest|svg)$/.test(rel) && !/_headers$|_redirects$/.test(rel)) continue;
    // release artifacts: only the manifest and checksum list are text we control
    if (rel.startsWith('downloads/') && !/^downloads\/(manifest\.json|SHA256SUMS\.txt)$/.test(rel)) continue;
    let text = readFileSync(file, 'utf8');
    if (isDev(rel)) for (const re of DEV_ALLOW) text = text.replace(re, '');
    for (const [label, re, applies] of DENY) {
      if (!applies(rel)) continue;
      const m = re.exec(text);
      if (m) hits.push(`${rel}: ${label} → "${text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, ' ')}"`);
    }
    const sn = (text.match(/supernode/gi) || []).length;
    if (sn > (SUPERNODE_MAX[rel] || 0)) hits.push(`${rel}: supernode ×${sn}`);
  }
  return hits;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const hits = scanPublic();
  if (hits.length) { console.log(hits.map((h) => '✗ ' + h).join('\n')); process.exit(1); }
  console.log('✓ no public disclosure hits');
}
