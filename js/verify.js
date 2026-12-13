// Vérification par le total du ticket : si la somme des lignes ne tombe pas juste,
// on essaie les autres lectures possibles des prix (chiffres sur lesquels la lecture
// a hésité) et on retient la combinaison la plus probable qui redonne le total exact.
import { round2 } from './text.js';

const EPS = 0.005;

/**
 * @param {Array<{total:number, quantity:number, unit:string, unitPrice:number}>} items
 * @param {number|null} total total imprimé sur le ticket
 * @param {Array<{from:string, value:number, score:number}>} alternatives
 * @returns {{items, corrected: number}} items corrigés (marqués `corrected`)
 */
export function correctWithTotal(items, total, alternatives = []) {
  if (!Number.isFinite(total) || !items.length || !alternatives.length) return { items, corrected: 0 };
  const sum = items.reduce((a, it) => a + it.total, 0);
  const diff = round2(sum - total);
  if (Math.abs(diff) < EPS) return { items, corrected: 0 };

  // Candidats par ligne : { index, value, score }
  const byFrom = new Map();
  for (const a of alternatives) {
    if (!Number.isFinite(a.value) || a.value <= 0) continue;
    const key = Number(a.from).toFixed(2);
    const list = byFrom.get(key) || [];
    const prev = list.find((x) => Math.abs(x.value - a.value) < EPS);
    if (prev) prev.score = Math.max(prev.score, a.score);
    else list.push({ value: round2(a.value), score: a.score });
    byFrom.set(key, list);
  }
  const cands = [];
  items.forEach((it, i) => {
    for (const c of byFrom.get(it.total.toFixed(2)) || []) {
      if (Math.abs(c.value - it.total) > EPS) cands.push({ i, value: c.value, score: c.score, delta: round2(c.value - it.total) });
    }
  });

  // Une correction, puis deux, puis trois ; on garde la plus probable
  let best = null;
  const consider = (combo) => {
    const idx = new Set(combo.map((c) => c.i));
    if (idx.size !== combo.length) return;
    const d = round2(combo.reduce((a, c) => a + c.delta, 0));
    if (Math.abs(d + diff) > EPS) return;
    const score = combo.reduce((a, c) => a * c.score, 1);
    if (!best || score > best.score) best = { combo, score };
  };
  for (const a of cands) consider([a]);
  if (!best) for (let x = 0; x < cands.length; x++) for (let y = x + 1; y < cands.length; y++) consider([cands[x], cands[y]]);
  if (!best && cands.length <= 60)
    for (let x = 0; x < cands.length; x++) for (let y = x + 1; y < cands.length; y++) for (let z = y + 1; z < cands.length; z++)
      consider([cands[x], cands[y], cands[z]]);
  if (!best) return { items, corrected: 0 };

  const out = items.map((it) => ({ ...it }));
  for (const c of best.combo) {
    const it = out[c.i];
    it.corrected = it.total;
    it.total = c.value;
    if (it.unit !== 'kg' && it.quantity > 0) it.unitPrice = round2(c.value / it.quantity);
  }
  return { items: out, corrected: best.combo.length };
}
