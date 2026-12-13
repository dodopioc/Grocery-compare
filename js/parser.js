// Analyse du texte d'un ticket de caisse (issu de l'OCR) en lignes d'articles.
// Gère les formats français courants :
//   COURGETTE VRAC                 1,33
//     0,535 kg x 2,49 EUR/kg
//   YAOURT NATURE x4   2 x 1,25     2,50
//   REMISE FIDELITE               -0,50
import { normalize, round2, toNumber, prettyName } from './text.js';

const PRICE = String.raw`-?\d{1,4}[.,]\d{2}`;
const PRICE_AT_END = new RegExp(String.raw`(${PRICE})\s*(?:€|eur|euros?|[ec](?![a-z]))?\s*(?:[a-d]|\d{1,2}|\*|[a-d]\d)?[\s\\|.,;:'"_~*-]*$`, 'i');
const ONLY_PRICE = new RegExp(String.raw`^[\s=:;|'"*.,_~-]*(${PRICE})\s*(?:€|eur|[ec])?\s*[a-d]?\s*$`, 'i');
const WEIGHT = /(\d{1,3}[.,]\d{1,3})\s*k\s*g\s*[x×*]\s*(\d{1,4}[.,]\d{2})\s*(?:€|eur|euros?)?\s*(?:\/\s*k\s*g)?/i;
const QTY = /(?:^|\s)(\d{1,3})\s*[x×*]\s*(\d{1,4}[.,]\d{2})\s*(?:€|eur)?(?:\s*\/?\s*u(?:nit[eé])?\b)?/i;

// Lignes qui ne sont pas des articles
const SKIP = [
  /\bsous[ -]?total\b/, /\btotal\b/, /\btva\b/, /\bt\.v\.a\b/, /\bht\b/, /\bttc\b/,
  /\bcb\b/, /\bcarte\b/, /\bvisa\b/, /\bmastercard\b/, /\bespeces?\b/, /\brendu\b/,
  /\bmonnaie\b/, /\ba payer\b/, /\bpaiement\b/, /\breglement\b/, /\bmerci\b/,
  /\bticket\b/, /\bcaisse\b/, /\bcaissier/, /\bsiret\b/, /\bsiren\b/, /\btel\b/,
  /\bwww\b/, /\.fr\b/, /\.com\b/, /\bfidelite\b.*\bsolde\b/, /\bsolde\b/, /\bcagnotte\b/,
  /\bnombre d.?articles?\b/, /\bnb\.? ?articles?\b/, /\barticles?\b\s*:?\s*\d+\s*$/,
  /\bmontant\b/, /\beuros?\b\s*$/, /\bauto(risation)?\b/, /\btransaction\b/, /\bsans contact\b/,
  /\bdebit\b/, /\bcredit\b/, /\bclient\b/, /\bbienvenue\b/, /\ba bientot\b/, /\bhoraires?\b/,
  /\bouvert\b/, /\bmagasin\b/, /\bdate\b/, /\bheure\b/, /\bn[°o] ?\d+/, /\bcheque\b/,
];
const DISCOUNT = /^(remise|reduc|reduction|bon|coupon|avantage|offre|ristourne)$/;

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/** « Total », y compris mal lu par l'OCR (« totan », « lotal », « tota1 »). */
function isTotalLine(norm) {
  if (/sous[ -]?total/.test(norm)) return false;
  return norm.split(/[^a-z0-9]+/).some((w) => w === 'total' || (w.length >= 4 && w.length <= 6 && editDistance(w, 'total') <= 1));
}

function isSkipped(norm) {
  return SKIP.some((re) => re.test(norm));
}

function letters(s) {
  return (s.match(/[a-zà-ÿ]/gi) || []).length;
}

/** Contient au moins un vrai mot (3 lettres d'affilée) : sinon c'est du bruit d'OCR. */
function hasWord(s) {
  return /[a-zà-ÿ]{3,}/i.test(s);
}

/** Retire le bruit et le code article en tête : « % 3 314% FOIN » -> « FOIN », mais garde « 6 OEUFS ». */
function stripLeadingNoise(s) {
  const t = s.trim().split(/\s+/);
  const noLetters = (w) => w !== undefined && !/[a-zà-ÿ]/i.test(w);
  // code article mal lu : « T151990 », « 374S59 » (≥ 4 chiffres, au plus une lettre)
  const isCode = (w) => (w.match(/\d/g) || []).length >= 4 && (w.match(/[a-zà-ÿ]/gi) || []).length <= 1;
  while (t.length > 1 && (isCode(t[0]) || (noLetters(t[0]) && (/[^0-9]/.test(t[0]) || t[0].length >= 4 || noLetters(t[1]))))) t.shift();
  return t.join(' ');
}

function cleanLabel(s) {
  return stripLeadingNoise(s)
    .replace(/[|_~={}\\]+/g, ' ')
    .replace(/\s+[a-d]\s*$/i, '') // code TVA isolé en fin de libellé
    .replace(/^[\s\-*.:>]+|[\s\-*.:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(line) {
  const m = line.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})\b/);
  if (!m) return null;
  let [, d, mo, y] = m;
  d = +d; mo = +mo; y = +y;
  if (y < 100) y += 2000;
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function makeItem(label, total) {
  return { label: cleanLabel(label), quantity: 1, unit: 'unité', unitPrice: total, total };
}

/**
 * @param {string} text texte brut du ticket
 * @returns {{items: Array<{label,quantity,unit,unitPrice,total}>, total: number|null, date: string|null}}
 */
export function parseReceipt(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/\t/g, ' ').trim()).filter(Boolean);
  const items = [];
  let total = null;
  let date = null;
  let pendingLabel = null; // libellé sans prix, en attente d'une ligne de poids / prix
  let pendingMeasure = null; // poids/quantité lu avant le libellé
  let lastItemLine = -2; // index de ligne du dernier article créé
  let done = false; // après le total : plus d'articles (paiement, TVA…)

  const applyMeasure = (item, m) => {
    item.quantity = m.quantity;
    item.unit = m.unit;
    item.unitPrice = m.unitPrice;
    if (!Number.isFinite(item.total)) item.total = m.total;
  };

  lines.forEach((raw, i) => {
    const norm = normalize(raw);
    if (!date) date = parseDate(raw);
    if (done) return;

    // Total du ticket
    if (isTotalLine(norm)) {
      const m = raw.match(PRICE_AT_END);
      if (m && total === null) total = toNumber(m[1]);
      if (items.length) done = true;
      pendingLabel = null;
      return;
    }

    // Ligne de poids : « 0,535 kg x 2,49 €/kg  1,33 »
    const w = raw.match(WEIGHT);
    if (w) {
      const quantity = toNumber(w[1]);
      const unitPrice = toNumber(w[2]);
      const after = raw.slice(w.index + w[0].length);
      const tm = after.match(PRICE_AT_END);
      const lineTotal = tm ? toNumber(tm[1]) : round2(quantity * unitPrice);
      const measure = { quantity, unit: 'kg', unitPrice, total: lineTotal };
      const before = cleanLabel(raw.slice(0, w.index));
      if (letters(before) >= 3 && !isSkipped(normalize(before))) {
        const it = makeItem(before, lineTotal);
        applyMeasure(it, measure);
        items.push(it);
        lastItemLine = i;
      } else if (pendingLabel) {
        const it = makeItem(pendingLabel, lineTotal);
        applyMeasure(it, measure);
        items.push(it);
        lastItemLine = i;
      } else if (items.length && lastItemLine === i - 1 && items[items.length - 1].unit !== 'kg') {
        applyMeasure(items[items.length - 1], measure);
      } else {
        pendingMeasure = measure;
      }
      pendingLabel = null;
      return;
    }

    // Prix seul sur la ligne (OCR qui sépare les colonnes)
    let op = raw.match(ONLY_PRICE);
    // Séparateur décimal perdu à la lecture (« 2499 » pour 24,99), seulement si un libellé attend son prix
    if (!op && pendingLabel) {
      const m = raw.match(/^[\s=:;|'"*.,_~-]*(\d{3,5})\s*(?:€|eur|[ec])?\s*$/i);
      if (m) op = [m[0], m[1].slice(0, -2) + '.' + m[1].slice(-2)];
    }
    if (op) {
      if (pendingLabel) {
        const it = makeItem(pendingLabel, toNumber(op[1]));
        if (pendingMeasure) { applyMeasure(it, pendingMeasure); pendingMeasure = null; }
        items.push(it);
        lastItemLine = i;
      }
      pendingLabel = null;
      return;
    }

    if (isSkipped(norm)) { pendingLabel = null; return; }

    // Ligne « 3 x 1,05 » sans total, sous le libellé
    const q0 = raw.match(QTY);
    if (q0 && !raw.slice(0, q0.index).trim() && letters(raw.replace(q0[0], '')) < 2 && !new RegExp(PRICE).test(raw.slice(q0.index + q0[0].length))) {
      const quantity = toNumber(q0[1]);
      const unitPrice = toNumber(q0[2]);
      const measure = { quantity, unit: 'unité', unitPrice, total: round2(quantity * unitPrice) };
      if (pendingLabel) {
        const it = makeItem(pendingLabel, measure.total);
        applyMeasure(it, measure);
        items.push(it);
        lastItemLine = i;
      } else if (items.length && lastItemLine === i - 1) {
        const prev = items[items.length - 1];
        prev.quantity = quantity;
        prev.unit = 'unité';
        prev.unitPrice = unitPrice;
      }
      pendingLabel = null;
      return;
    }

    const pm = raw.match(PRICE_AT_END);
    if (pm) {
      const price = toNumber(pm[1]);
      let label = raw.slice(0, pm.index);
      // Remise : on la déduit de l'article précédent
      if (price < 0 || DISCOUNT.test(norm.split(' ')[0])) {
        if (items.length) {
          const prev = items[items.length - 1];
          prev.total = round2(prev.total - Math.abs(price));
          if (prev.unit === 'unité') prev.unitPrice = round2(prev.total / prev.quantity);
        }
        pendingLabel = null;
        return;
      }
      // Quantité dans la ligne : « YAOURT 2 x 1,25  2,50 »
      const q = label.match(QTY);
      let measure = null;
      if (q) {
        const quantity = toNumber(q[1]);
        const unitPrice = toNumber(q[2]);
        if (quantity >= 1 && Math.abs(quantity * unitPrice - price) <= 0.02 + 0.01 * quantity) {
          measure = { quantity, unit: 'unité', unitPrice, total: price };
          label = label.slice(0, q.index);
        }
      }
      label = cleanLabel(label);
      if (!hasWord(label)) {
        // Ligne « 2 x 1,25  2,50 » ou « = 53,00 € » sous le libellé
        if (pendingLabel) {
          const it = makeItem(pendingLabel, price);
          if (measure) applyMeasure(it, measure);
          else if (pendingMeasure) { applyMeasure(it, pendingMeasure); pendingMeasure = null; }
          items.push(it);
          lastItemLine = i;
        } else if (measure && items.length && lastItemLine === i - 1) {
          applyMeasure(items[items.length - 1], measure);
        }
        pendingLabel = null;
        return;
      }
      const it = makeItem(label, price);
      if (measure) applyMeasure(it, measure);
      else if (pendingMeasure) applyMeasure(it, pendingMeasure);
      pendingMeasure = null;
      items.push(it);
      lastItemLine = i;
      pendingLabel = null;
      return;
    }

    // Ligne de bruit (OCR) : on garde le libellé en attente
    if (!hasWord(raw)) return;
    // Libellé sans prix : on le garde pour la ligne suivante
    pendingLabel = !parseDate(raw) ? raw : null;
  });

  const clean = items
    .filter((it) => it.label && Number.isFinite(it.total) && it.total > 0)
    // Ligne « total » mal lue prise pour un article
    .filter((it, _, all) => !(Number.isFinite(total) && all.length > 1 && it.total >= total * 0.9))
    .map((it) => ({
      ...it,
      label: it.label,
      name: prettyName(it.label),
      quantity: round2(it.quantity * 1000) / 1000 || 1,
      unitPrice: round2(it.unitPrice),
      total: round2(it.total),
    }));
  return { items: clean, total, date };
}
