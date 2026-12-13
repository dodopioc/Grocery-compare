// Graphique SVG « prix dans le temps » pour un article dans un magasin.
// Une seule série : ligne 2px, points ≥ 8px, grille discrète, info-bulle au toucher.
import { formatDate, formatPrice } from './text.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 0.5; max += 0.5; }
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

/**
 * @param {HTMLElement} container
 * @param {Array<{date:string, unitPrice:number}>} points triés par date
 * @param {string} unit libellé d'unité (€/kg…)
 */
export function drawPriceChart(container, points, unit) {
  container.innerHTML = '';
  const W = Math.max(280, container.clientWidth || 320);
  const H = 220;
  const m = { top: 16, right: 16, bottom: 34, left: 52 };
  const iw = W - m.left - m.right;
  const ih = H - m.top - m.bottom;

  const t = points.map((p) => new Date(p.date + 'T12:00:00').getTime());
  let t0 = Math.min(...t), t1 = Math.max(...t);
  if (t0 === t1) { t0 -= 86400000 * 3; t1 += 86400000 * 3; }
  const prices = points.map((p) => p.unitPrice);
  const yt = niceTicks(Math.min(...prices) * 0.95, Math.max(...prices) * 1.05);
  const y0 = yt[0], y1 = yt[yt.length - 1];
  const inset = 22; // marge intérieure pour que points et étiquettes ne touchent pas l'axe
  const x = (v) => m.left + inset + ((v - t0) / (t1 - t0)) * (iw - 2 * inset);
  const y = (v) => m.top + ih - ((v - y0) / (y1 - y0)) * ih;

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'img',
    'aria-label': `Évolution du prix (${unit})` });

  // Grille et axe Y
  for (const v of yt) {
    el('line', { x1: m.left, x2: W - m.right, y1: y(v), y2: y(v), class: 'grid' }, svg);
    const tx = el('text', { x: m.left - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg);
    tx.textContent = v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  const unitTx = el('text', { x: 4, y: 10, class: 'axis' }, svg);
  unitTx.textContent = unit;

  // Axe X : première et dernière date (+ milieu si la place le permet)
  const xTicks = t0 === t1 ? [t0] : [t0, (t0 + t1) / 2, t1];
  xTicks.forEach((v, i) => {
    const tx = el('text', { x: x(v), y: H - 10, class: 'axis',
      'text-anchor': i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle' }, svg);
    tx.textContent = new Date(v).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' });
  });

  // Ligne
  if (points.length > 1) {
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(t[i]).toFixed(1)},${y(p.unitPrice).toFixed(1)}`).join(' ');
    el('path', { d, class: 'line' }, svg);
  }
  // Points
  const dots = points.map((p, i) => el('circle', { cx: x(t[i]), cy: y(p.unitPrice), r: 4.5, class: 'dot' }, svg));

  // Étiquettes directes sélectives : premier, dernier, min, max
  const label = (i, above = true) => {
    const tx = el('text', { x: x(t[i]), y: y(points[i].unitPrice) + (above ? -10 : 18), class: 'value', 'text-anchor': 'middle' }, svg);
    tx.textContent = formatPrice(points[i].unitPrice);
  };
  const iMin = prices.indexOf(Math.min(...prices));
  const iMax = prices.indexOf(Math.max(...prices));
  const labelled = new Set([points.length - 1, iMax, iMin]);
  for (const i of labelled) label(i, i !== iMin || iMin === iMax);

  // Réticule + info-bulle
  const cross = el('line', { y1: m.top, y2: m.top + ih, class: 'cross', visibility: 'hidden' }, svg);
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;
  container.style.position = 'relative';
  const hit = el('rect', { x: m.left, y: m.top, width: iw, height: ih, fill: 'transparent' }, svg);
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let best = 0;
    t.forEach((v, i) => { if (Math.abs(x(v) - px) < Math.abs(x(t[best]) - px)) best = i; });
    const cx = x(t[best]);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
    cross.setAttribute('visibility', 'visible');
    dots.forEach((d, i) => d.classList.toggle('active', i === best));
    const p = points[best];
    tip.innerHTML = `<strong>${formatPrice(p.unitPrice)}</strong> ${unit.replace('€', '')}<br>${formatDate(p.date)}`;
    tip.hidden = false;
    const left = (cx / W) * r.width;
    tip.style.left = Math.min(Math.max(left, 50), r.width - 50) + 'px';
    tip.style.top = (y(p.unitPrice) / H) * r.height - 8 + 'px';
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; dots.forEach((d) => d.classList.remove('active')); };
  hit.addEventListener('pointermove', show);
  hit.addEventListener('pointerdown', show);
  hit.addEventListener('pointerleave', hide);

  container.appendChild(svg);
  container.appendChild(tip);
}
