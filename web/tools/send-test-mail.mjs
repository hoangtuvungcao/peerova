#!/usr/bin/env node
// Opt-in: sends ONE test email to SMTP_USER itself (your own mailbox) using web/.dev.vars (+ env overrides).
// Prints only success/failure and the SMTP response code — never credentials.
//   node tools/send-test-mail.mjs
import { loadDevVars } from '../server/node-server.mjs';
import { connectSmtpNode } from '../server/smtp-node.mjs';
import { mailConfig, mailConfigured, sendMail, parseAddress } from '../src/mail.js';
import { templates } from '../src/emails.js';

const env = { ...loadDevVars(), ...process.env };
if (!mailConfigured(env)) { console.log('FAIL: SMTP not configured (need SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM)'); process.exit(1); }
const cfg = mailConfig(env);
const to = parseAddress(cfg.user).addr;   // only ever the owner's own mailbox
const t = templates.test({ site: env.SITE_URL || 'https://peerova.example' });
try {
  const r = await sendMail(cfg, connectSmtpNode, { to, ...t });
  console.log(`OK: test email accepted by the SMTP server (code ${r.code}) for ${to.replace(/^(.).*(@.*)$/, '$1***$2')}`);
} catch (e) {
  console.log(`FAIL: SMTP code ${e.code || 'n/a'} — ${e.message}`);
  process.exit(1);
}
