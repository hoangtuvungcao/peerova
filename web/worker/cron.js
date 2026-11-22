// Small scheduled Worker for expiry-reminder emails (Pages Functions cannot have Cron Triggers).
// Deploy: cd web/worker && npx wrangler deploy   (shares the D1 database + SMTP secrets with the site)
import { runScheduled } from '../src/app.js';
import { connectSmtpCloudflare } from '../functions/api/[[path]].js';

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env, { connectSmtp: connectSmtpCloudflare }).then((sent) => console.log('reminders sent', sent.length)));
  },
};
