#!/usr/bin/env node
// Regenerates tools/test-vector.json (deterministic: Ed25519 signatures are deterministic).
import { writeFileSync } from 'node:fs';
import { b64urlEncode, loadSigningKey, signLease, leasePayloadJson, sha256Hex, toHex } from '../src/crypto.js';

// Fixed TEST seed = SHA-256("peerova test vector seed v1"). NEVER use in production.
const seedHex = await sha256Hex('peerova test vector seed v1');
const seed = Uint8Array.from(seedHex.match(/../g), (h) => parseInt(h, 16));
const seedB64 = b64urlEncode(seed);
const keys = await loadSigningKey(seedB64);
const payload = { v: 1, lid: 'lic_test0000000000001', pid: 'prj_test0000000000001', plan: 'indie', srv: 3, ccu: 200,
  mid: '0123456789abcdef0123456789abcdef', iat: 1761955200, exp: 1762560000 };
const token = await signLease(keys, payload);
const [, p64, s64] = token.split('.');
const out = {
  description: 'peerova lease token test vector (CONTRACT §2). Test-only key; never use in production.',
  seed_b64url: seedB64,
  seed_hex: seedHex,
  public_key_b64url: b64urlEncode(keys.publicRaw),
  public_key_hex: toHex(keys.publicRaw),
  payload,
  payload_json: leasePayloadJson(payload),
  signing_input: 'pvl1.' + p64,
  signature_b64url: s64,
  lease: token,
  expect: { valid_for_mid: payload.mid, valid_when_now_lt: payload.exp },
};
// CONTRACT §7 (v2): same payload + "spk" (b64url 32-byte server static key), appended last.
const spk = b64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => i));
const payloadV2 = { ...payload, spk };
const tokenV2 = await signLease(keys, payloadV2);
out.v2 = { payload: payloadV2, payload_json: leasePayloadJson(payloadV2), signing_input: tokenV2.split('.').slice(0, 2).join('.'), lease: tokenV2 };
writeFileSync(new URL('./test-vector.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
