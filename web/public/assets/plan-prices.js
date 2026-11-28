// Shared price arithmetic: a missing/invalid price must never become a free plan.
export function planAmount(plan, currency, months = 1) {
  if (!plan || ![1, 3, 6, 12].includes(months) || !['VND', 'USD'].includes(currency)) return null;
  const value = plan[currency === 'VND' ? 'vnd' : 'usd'];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const scaled = currency === 'VND' ? value : value * 100;
  const monthly = Math.round(scaled);
  if ((currency === 'VND' && !Number.isInteger(value)) || Math.abs(scaled - monthly) > 1e-7) return null;
  const total = monthly * (months === 12 ? 10 : months);
  return Number.isSafeInteger(total) ? total : null;
}
