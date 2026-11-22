// Relay limits shared by every deployment (Cloudflare Durable Object, Node/VPS).
// `dev` applies to rooms whose server has no valid lease (CONTRACT §12).
export const RELAY_LIMITS = {
  dev: { maxBytes: 50 * 1024 * 1024, maxSecs: 10 * 60 },
  licensed: { maxBytes: 0, maxSecs: 24 * 3600 },
  pairWaitSecs: 30,
  maxMessage: 64 * 1024,
};
