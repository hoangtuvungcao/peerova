// Dependency-free SVG charts (built with DOM APIs, no innerHTML). Hover tooltips + table fallback.
import { el, fmtNum } from './common.js?v=20261128-free1';

const W = 640, H = 230, M = { l: 44, r: 12, t: 12, b: 28 };
/** Nice integer axis for counts / money: step is 1, 2 or 5 × 10^k (never below 1), at most ~5 ticks, no duplicate labels. */
export function niceScale(v) {
  const top = Math.max(1, Number(v) || 0);
  const raw = top / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  const step = Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p);
  const max = Math.max(step, Math.ceil(top / step) * step);
  return { max, step, ticks: Math.round(max / step) };
}
const niceMax = (v) => niceScale(v);
const short = (d) => d.slice(5).replace('-', '/');

function frame(scale, labels) {
  const g = el('g', { class: 'axis' });
  const ih = H - M.t - M.b;
  for (let i = 0; i <= scale.ticks; i++) {
    const y = M.t + ih - (ih * i) / scale.ticks;
    g.append(el('line', { class: 'grid-line', x1: M.l, x2: W - M.r, y1: y, y2: y }));
    g.append(el('text', { x: M.l - 6, y: y + 4, 'text-anchor': 'end' }, fmtNum(scale.step * i)));
  }
  const iw = W - M.l - M.r;
  const step = Math.max(1, Math.ceil(labels.length / 8));
  labels.forEach((lb, i) => {
    if (i % step) return;
    const x = M.l + (iw * (i + 0.5)) / labels.length;
    g.append(el('text', { x, y: H - 8, 'text-anchor': 'middle' }, short(lb)));
  });
  return g;
}

function tipBox(wrap) {
  const tip = el('div', { class: 'chart-tip hidden' });
  wrap.append(tip);
  return (show, x, y, rows) => {
    if (!show) { tip.classList.add('hidden'); return; }
    tip.replaceChildren(...rows);
    tip.classList.remove('hidden');
    const r = wrap.getBoundingClientRect();
    const px = (x / W) * r.width, py = (y / H) * r.height;
    tip.style.left = Math.min(r.width - tip.offsetWidth - 4, Math.max(4, px + 12)) + 'px';
    tip.style.top = Math.max(0, py - tip.offsetHeight - 8) + 'px';
  };
}

/** Single-series line (title names it, so no legend). */
export function lineChart(series, key, label) {
  const wrap = el('div', { class: 'chart' });
  const scale = niceMax(Math.max(0, ...series.map((d) => d[key])));
  const max = scale.max;
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const x = (i) => M.l + (iw * (i + 0.5)) / series.length;
  const y = (v) => M.t + ih - (ih * v) / max;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
  svg.append(frame(scale, series.map((d) => d.day)));
  const pts = series.map((d, i) => `${x(i)},${y(d[key])}`).join(' ');
  svg.append(el('polyline', { points: pts, fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  const cross = el('line', { y1: M.t, y2: H - M.b, stroke: 'var(--line-2)', 'stroke-width': 1, class: 'hidden' });
  const dot = el('circle', { r: 4.5, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 2, class: 'hidden' });
  svg.append(cross, dot);
  wrap.append(svg);
  const tip = tipBox(wrap);
  series.forEach((d, i) => {
    const hit = el('rect', { class: 'hit', x: x(i) - iw / series.length / 2, y: M.t, width: iw / series.length, height: ih });
    hit.addEventListener('mouseenter', () => {
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.classList.remove('hidden');
      dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(d[key])); dot.classList.remove('hidden');
      tip(true, x(i), y(d[key]), [el('div', { class: 'muted' }, d.day), el('div', { class: 'row-t' }, el('b', {}, fmtNum(d[key])), ' ', label)]);
    });
    svg.append(hit);
  });
  svg.addEventListener('mouseleave', () => { tip(false); cross.classList.add('hidden'); dot.classList.add('hidden'); });
  return wrap;
}

/** Stacked bars, fixed series order/colours; legend + per-bar tooltip. */
export function stackedBars(series, keys) {
  const wrap = el('div', { class: 'chart' });
  wrap.append(el('div', { class: 'legend' }, keys.map((k, i) => el('span', {}, el('i', { class: `sw-${i + 1}` }), k.label))));
  const total = (d) => keys.reduce((a, k) => a + d[k.key], 0);
  const scale = niceMax(Math.max(0, ...series.map(total)));
  const max = scale.max;
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const bw = Math.max(3, Math.min(26, (iw / series.length) * 0.62));
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'connections by method' });
  svg.append(frame(scale, series.map((d) => d.day)));
  const tip = tipBox(wrap);
  series.forEach((d, i) => {
    const cx = M.l + (iw * (i + 0.5)) / series.length;
    let acc = 0;
    const g = el('g', {});
    keys.forEach((k, j) => {
      const v = d[k.key];
      if (!v) return;
      const h = (ih * v) / max;
      const yTop = M.t + ih - (ih * (acc + v)) / max;
      acc += v;
      // 2px surface gap between stacked segments
      g.append(el('rect', { x: cx - bw / 2, y: yTop, width: bw, height: Math.max(0, h - 2), rx: 2, fill: `var(--series-${j + 1})` }));
    });
    svg.append(g);
    const hit = el('rect', { class: 'hit', x: cx - iw / series.length / 2, y: M.t, width: iw / series.length, height: ih });
    hit.addEventListener('mouseenter', () => tip(true, cx, M.t + ih - (ih * total(d)) / max, [
      el('div', { class: 'muted' }, d.day),
      ...keys.map((k, j) => el('div', { class: 'row-t' }, el('i', { class: `sw-${j + 1}` }), `${k.label}: `, el('b', {}, fmtNum(d[k.key])))),
    ]));
    svg.append(hit);
  });
  svg.addEventListener('mouseleave', () => tip(false));
  wrap.append(svg);
  return wrap;
}

export function dataTable(series, cols) {
  return el('div', { class: 'table-wrap' }, el('table', {},
    el('thead', {}, el('tr', {}, cols.map((c) => el('th', {}, c.label)))),
    el('tbody', {}, series.map((d) => el('tr', {}, cols.map((c) => el('td', {}, c.key === 'day' ? d.day : fmtNum(d[c.key]))))))));
}

/** Compact sparkline (single series, title/label names it). values: numbers oldest → newest. */
export function sparkline(values, { width = 240, height = 48, label = '' } = {}) {
  const vs = values.length ? values : [0];
  const max = Math.max(1, ...vs);
  const step = vs.length > 1 ? (width - 4) / (vs.length - 1) : 0;
  const pts = vs.map((v, i) => `${2 + i * step},${height - 4 - ((height - 8) * v) / max}`).join(' ');
  const last = vs[vs.length - 1];
  return el('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'sparkline', role: 'img', 'aria-label': `${label}: ${last}` },
    el('polyline', { points: pts, fill: 'none', stroke: 'var(--series-1)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    el('circle', { cx: 2 + (vs.length - 1) * step, cy: height - 4 - ((height - 8) * last) / max, r: 3.5, fill: 'var(--series-1)', stroke: 'var(--surface)', 'stroke-width': 1.5 }));
}
