// Plan defaults (CONTRACT §4). Override at deploy time with env PLANS_JSON, e.g.
// PLANS_JSON='{"indie":{"vnd":250000,"usd":10}}'  (merged per field).
export const DEFAULT_PLANS = {
  dev:        { srv: 1,   ccu: 3,      vnd: 0,       usd: 0,   buyable: false, features: { hide_ip: false, ban: false, vpn: true } },
  trial:      { srv: 1,   ccu: 50,     vnd: 0,       usd: 0,   buyable: false, days: 14, features: { hide_ip: true, ban: true, vpn: true } },
  indie:      { srv: 2,   ccu: 200,    vnd: 49000,   usd: 2,   buyable: true, features: { hide_ip: false, ban: true, vpn: true } },
  pro:        { srv: 5,   ccu: 1000,   vnd: 129000,  usd: 5,   buyable: true, features: { hide_ip: true, ban: true, vpn: true } },
  studio:     { srv: 15,  ccu: 5000,   vnd: 399000,  usd: 16,  buyable: true, features: { hide_ip: true, ban: true, vpn: true } },
  // ccu = concurrent players per server. Enterprise: contact sales (10,000+; a custom ccu can be set by an admin per license);
  // prices are "from" figures shown on the pricing page.
  enterprise: { srv: 100, ccu: 10000,  vnd: 1490000, usd: 59,  buyable: false, contact: true, features: { hide_ip: true, ban: true, vpn: true } },
  none:       { srv: 0,   ccu: 0,      vnd: 0,       usd: 0,   buyable: false, features: { hide_ip: false, ban: false, vpn: false } },
};
/** Plans a customer can buy in the dashboard, in display order. */
// features: hide_ip = hide server IP (anti-DDoS), ban = ban players by address, vpn = private network mode.
export const BUYABLE_ORDER = ['indie', 'pro', 'studio'];

export const ALLOWED_MONTHS = [1, 3, 6, 12];
// Yearly = 10x monthly (2 months free).
export const priceMultiplier = (months) => (months === 12 ? 10 : months);

export function getPlans(env) {
  const plans = JSON.parse(JSON.stringify(DEFAULT_PLANS));
  if (env && env.PLANS_JSON) {
    try {
      const o = JSON.parse(env.PLANS_JSON);
      for (const [k, v] of Object.entries(o)) plans[k] = { ...(plans[k] || {}), ...v };
    } catch { /* ignore bad override */ }
  }
  return plans;
}

export function mergePlans(base, override) {
  const plans = JSON.parse(JSON.stringify(base));
  if (override && typeof override === 'object') {
    for (const [k, v] of Object.entries(override)) if (v && typeof v === 'object') plans[k] = { ...(plans[k] || {}), ...v };
  }
  return plans;
}

/** Validates an admin plan edit; returns a clean override object or throws. */
export function sanitizePlanEdit(input) {
  const out = {};
  const ALLOWED = ['dev', 'trial', 'indie', 'pro', 'studio', 'enterprise'];
  for (const [k, v] of Object.entries(input || {})) {
    if (!ALLOWED.includes(k) || !v || typeof v !== 'object') throw new Error('bad_plan:' + k);
    const o = {};
    for (const f of ['srv', 'ccu', 'vnd', 'days']) if (v[f] !== undefined) {
      const n = Math.trunc(Number(v[f]));
      if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new Error('bad_value:' + k + '.' + f);
      o[f] = n;
    }
    if (v.usd !== undefined) {
      const n = Math.round(Number(v.usd) * 100) / 100;
      if (!Number.isFinite(n) || n < 0 || n > 1e6) throw new Error('bad_value:' + k + '.usd');
      o.usd = n;
    }
    if (v.buyable !== undefined && BUYABLE_ORDER.includes(k)) o.buyable = !!v.buyable;
    out[k] = o;
  }
  return out;
}

/** Amount in minor units: VND (integer dong) or USD cents. */
export function orderAmount(plans, plan, months, currency) {
  const p = plans[plan];
  if (!p || !p.buyable) return null;
  const mult = priceMultiplier(months);
  return currency === 'VND' ? p.vnd * mult : Math.round(p.usd * 100) * mult;
}

export const monthsToDays = (months) => (months === 12 ? 365 : months * 30);
