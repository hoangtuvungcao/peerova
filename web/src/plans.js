// All public plans are free. Limits can still be overridden per deployment.
// Existing trial keys remain readable, but no new trial is advertised or issued.
export const FREE_EXPIRES_AT = 253402300799; // No plan deadline; year 9999 fits existing timestamp contracts.
export const DEFAULT_PLANS = {
  dev:        { srv: 1,   ccu: 3,      vnd: 0, usd: 0, buyable: true, features: { hide_ip: false, ban: false, vpn: true } },
  trial:      { srv: 1,   ccu: 50,     vnd: 0, usd: 0, buyable: false, days: 0, features: { hide_ip: true, ban: true, vpn: true } },
  indie:      { srv: 2,   ccu: 200,    vnd: 0, usd: 0, buyable: true, features: { hide_ip: false, ban: true, vpn: true } },
  pro:        { srv: 5,   ccu: 1000,   vnd: 0, usd: 0, buyable: true, features: { hide_ip: true, ban: true, vpn: true } },
  studio:     { srv: 15,  ccu: 5000,   vnd: 0, usd: 0, buyable: true, features: { hide_ip: true, ban: true, vpn: true } },
  enterprise: { srv: 100, ccu: 10000,  vnd: 0, usd: 0, buyable: true, contact: false, features: { hide_ip: true, ban: true, vpn: true } },
  none:       { srv: 0,   ccu: 0,      vnd: 0,       usd: 0,   buyable: false, features: { hide_ip: false, ban: false, vpn: false } },
};
/** Plans a customer can buy in the dashboard, in display order. */
// features: hide_ip = hide server IP (anti-DDoS), ban = ban players by address, vpn = private network mode.
export const BUYABLE_ORDER = ['dev', 'indie', 'pro', 'studio', 'enterprise'];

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
  return applyFreePricing(plans);
}

/** Apply last, including after saved overrides, so old paid settings cannot return. */
export function applyFreePricing(plans) {
  const out = JSON.parse(JSON.stringify(plans));
  for (const [key, plan] of Object.entries(out)) {
    plan.vnd = 0; plan.usd = 0; plan.days = 0; plan.contact = false;
    if (!BUYABLE_ORDER.includes(key)) plan.buyable = false;
  }
  return out;
}

export function mergePlans(base, override) {
  const plans = JSON.parse(JSON.stringify(base));
  if (override && typeof override === 'object') {
    for (const [k, v] of Object.entries(override)) if (v && typeof v === 'object') plans[k] = { ...(plans[k] || {}), ...v };
  }
  return plans;
}

const EDITABLE_PLANS = ['dev', 'trial', 'indie', 'pro', 'studio', 'enterprise'];
const EDITABLE_FIELDS = ['srv', 'ccu', 'vnd', 'days', 'usd', 'buyable'];
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function planNumber(value, field, max, integer = false) {
  // Keep decimal strings compatible with API clients, but never coerce an empty
  // input, null, a boolean or an object into a real price of zero.
  if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max || (integer && !Number.isInteger(value))) throw new Error('bad_value:' + field);
  return value;
}

/** Validates an admin plan edit; returns a clean override object or throws. */
export function sanitizePlanEdit(input = {}) {
  if (!isRecord(input)) throw new Error('bad_plan:plans');
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (!EDITABLE_PLANS.includes(k) || !isRecord(v)) throw new Error('bad_plan:' + k);
    const o = {};
    for (const f of ['srv', 'ccu', 'vnd', 'days']) if (Object.hasOwn(v, f)) {
      o[f] = planNumber(v[f], k + '.' + f, 1e9, true);
    }
    if (Object.hasOwn(v, 'usd')) {
      const n = planNumber(v.usd, k + '.usd', 1e6);
      const cents = Math.round(n * 100);
      if (Math.abs(n * 100 - cents) > 1e-7) throw new Error('bad_value:' + k + '.usd');
      o.usd = cents / 100;
    }
    for (const field of ['vnd', 'usd']) if (o[field] !== undefined && o[field] !== 0) throw new Error('bad_value:' + k + '.' + field);
    if (Object.hasOwn(v, 'buyable')) {
      if (typeof v.buyable !== 'boolean') throw new Error('bad_value:' + k + '.buyable');
      if (BUYABLE_ORDER.includes(k)) o.buyable = v.buyable;
    }
    out[k] = o;
  }
  return out;
}

/** Apply a partial edit while retaining valid fields from earlier saved edits. */
export function mergePlanEdits(previous, input) {
  const edit = sanitizePlanEdit(input);
  const saved = {};
  if (isRecord(previous)) for (const [k, v] of Object.entries(previous)) {
    if (!EDITABLE_PLANS.includes(k) || !isRecord(v)) continue;
    for (const f of EDITABLE_FIELDS) if (Object.hasOwn(v, f)) {
      try {
        const clean = sanitizePlanEdit({ [k]: { [f]: v[f] } })[k];
        if (Object.keys(clean).length) saved[k] = { ...(saved[k] || {}), ...clean };
      } catch { /* A malformed old field must not discard other valid edits. */ }
    }
  }
  return mergePlans(saved, edit);
}

/** Amount in minor units: VND (integer dong) or USD cents. */
export function orderAmount(plans, plan, months, currency) {
  const p = plans[plan];
  if (!p || !p.buyable) return null;
  const mult = priceMultiplier(months);
  return currency === 'VND' ? p.vnd * mult : Math.round(p.usd * 100) * mult;
}

export const monthsToDays = (months) => (months === 12 ? 365 : months * 30);
