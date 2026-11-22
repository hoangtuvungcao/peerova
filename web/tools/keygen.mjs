#!/usr/bin/env node
// Generates a new Ed25519 license-authority key.
// Prints LICENSE_SIGNING_KEY (b64url 32-byte seed, SECRET) and the raw public key (b64url, embed in core).
import { b64urlEncode, randomBytes, loadSigningKey } from '../src/crypto.js';

const seed = b64urlEncode(randomBytes(32));
const k = await loadSigningKey(seed);
console.log('LICENSE_SIGNING_KEY=' + seed + '   # secret: wrangler pages secret put LICENSE_SIGNING_KEY');
console.log('LICENSE_PUBLIC_KEY=' + b64urlEncode(k.publicRaw) + '   # public: embed in Peerova core / GET /api/v1/pubkey');
