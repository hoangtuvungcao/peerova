#!/usr/bin/env node
// Signs web/public/downloads/SHA256SUMS.txt with the release key → SHA256SUMS.sig.
//   node web/tools/sign-release.mjs <release.seed> <SHA256SUMS.txt>
//   node web/tools/sign-release.mjs --new <release.seed>    (create key, print public key)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { b64urlEncode, randomBytes, loadSigningKey } from '../src/crypto.js';

const [a, b] = process.argv.slice(2);
if (a === '--new') {
  if (existsSync(b)) throw new Error(b + ' đã tồn tại');
  const seed = b64urlEncode(randomBytes(32));
  writeFileSync(b, seed + '\n', { mode: 0o600 });
  const k = await loadSigningKey(seed);
  console.log(b64urlEncode(k.publicRaw));
} else {
  const k = await loadSigningKey(readFileSync(a, 'utf8').trim());
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', k.privateKey, readFileSync(b)));
  writeFileSync(b.replace(/\.txt$/, '.sig'), b64urlEncode(sig) + '\n');
  console.log('signed ' + b + ' with ' + b64urlEncode(k.publicRaw));
}
