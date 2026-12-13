// Lecture du ticket hors ligne avec PaddleOCR (PP-OCRv4) exécuté sur le téléphone
// via onnxruntime-web. Beaucoup plus robuste que Tesseract sur les tickets froissés.
//   1. détection : carte de probabilité « texte » (modèle DB)
//   2. découpage : composantes connexes -> rectangles orientés (sans OpenCV)
//   3. reconnaissance : chaque ligne redressée, hauteur 48 px, décodage CTC
//   4. regroupement des morceaux en lignes du ticket (libellé … prix)

const BASE = new URL('../vendor/', import.meta.url).href;
let enginePromise = null;

async function loadEngine(onProgress) {
  const ort = await import('../vendor/ort/ort.wasm.min.mjs');
  ort.env.wasm.wasmPaths = BASE + 'ort/';
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  onProgress(5, 'Chargement du module de lecture (une seule fois)…');
  const [det, rec, keys] = await Promise.all([
    ort.InferenceSession.create(BASE + 'paddleocr/det.onnx', opts),
    ort.InferenceSession.create(BASE + 'paddleocr/rec.onnx', opts),
    fetch(BASE + 'paddleocr/keys.txt').then((r) => r.text()),
  ]);
  const dict = [...keys.split('\n'), ' '];
  return { ort, det, rec, dict };
}

function engine(onProgress) {
  if (!enginePromise) enginePromise = loadEngine(onProgress).catch((e) => { enginePromise = null; throw e; });
  return enginePromise;
}

/** Image RGBA -> tenseur [1,3,h,w] en BGR, valeurs (x/255 - mean)/std. */
function toTensor(ort, imageData, mean, std) {
  const { data, width: w, height: h } = imageData;
  const n = w * h;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = (data[i * 4 + 2] / 255 - mean) / std; // B
    out[n + i] = (data[i * 4 + 1] / 255 - mean) / std; // G
    out[2 * n + i] = (data[i * 4] / 255 - mean) / std; // R
  }
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}

/** Composantes connexes de la carte de probabilité -> boîtes orientées. */
function findBoxes(prob, w, h, { thresh = 0.3, boxThresh = 0.5, minSide = 3, unclip = 1.6 } = {}) {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes = [];
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (label[start] || prob[start] <= thresh) continue;
    // Parcours en profondeur (4-connexité)
    let sp = 0;
    stack[sp++] = start;
    label[start] = next;
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sp_ = 0;
    const pts = [];
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p / w) | 0;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sp_ += prob[p];
      pts.push(x, y);
      if (x > 0 && !label[p - 1] && prob[p - 1] > thresh) { label[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && !label[p + 1] && prob[p + 1] > thresh) { label[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && !label[p - w] && prob[p - w] > thresh) { label[p - w] = next; stack[sp++] = p - w; }
      if (y < h - 1 && !label[p + w] && prob[p + w] > thresh) { label[p + w] = next; stack[sp++] = p + w; }
    }
    next++;
    if (n < 10 || sp_ / n < boxThresh) continue;
    // Orientation par analyse en composantes principales
    const mx = sx / n, my = sy / n;
    const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
    let angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    if (Math.abs(angle) > 0.35) angle = 0; // > 20° : probablement un bloc, on reste horizontal
    const ca = Math.cos(angle), sa = Math.sin(angle);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const dx = pts[i] - mx, dy = pts[i + 1] - my;
      const u = dx * ca + dy * sa, v = -dx * sa + dy * ca;
      if (u < u0) u0 = u; if (u > u1) u1 = u;
      if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    let len = u1 - u0 + 1, thick = v1 - v0 + 1;
    if (Math.min(len, thick) < minSide) continue;
    // « Unclip » : le modèle rétrécit les zones de texte, on les regonfle
    const d = (len * thick * unclip) / (2 * (len + thick));
    const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
    boxes.push({
      cx: mx + cu * ca - cv * sa,
      cy: my + cu * sa + cv * ca,
      len: len + 2 * d,
      thick: thick + 2 * d,
      angle,
    });
  }
  return boxes;
}

/**
 * Décodage CTC glouton. Pour chaque caractère, on garde aussi les autres lectures
 * possibles (ex. « 6 » à 70 %, « 8 » à 25 %) : elles servent à corriger les prix avec le total.
 */
function ctcDecode(data, steps, classes, dict) {
  const chars = [];
  let last = 0;
  for (let t = 0; t < steps; t++) {
    const o = t * classes;
    let best = 0, bv = -Infinity, second = 0, sv = -Infinity, third = 0, tv = -Infinity;
    for (let c = 0; c < classes; c++) {
      const v = data[o + c];
      if (v > bv) { third = second; tv = sv; second = best; sv = bv; best = c; bv = v; }
      else if (v > sv) { third = second; tv = sv; second = c; sv = v; }
      else if (v > tv) { third = c; tv = v; }
    }
    if (best !== 0 && best !== last) {
      chars.push({ c: dict[best - 1] ?? '', p: bv, alts: [] });
    }
    if (best !== 0 && chars.length) {
      const ch = chars[chars.length - 1];
      if (bv >= ch.p) {
        ch.p = bv;
        ch.alts = [[second, sv], [third, tv]].filter(([k]) => k !== 0).map(([k, v]) => [dict[k - 1] ?? '', v]);
      }
    }
    last = best;
  }
  const text = chars.map((c) => c.c).join('');
  const conf = chars.length ? chars.reduce((a, c) => a + c.p, 0) / chars.length : 0;
  return { text, conf, chars };
}

const PRICE_RE = /\d{1,4}[.,]\d{2}/g;

/** Autres valeurs plausibles d'un prix lu, d'après les hésitations du modèle sur chaque chiffre. */
function priceAlternatives(dec) {
  const out = [];
  const t = dec.text;
  for (const m of t.matchAll(PRICE_RE)) {
    const base = m[0].replace(',', '.');
    for (let i = 0; i < m[0].length; i++) {
      const ch = dec.chars[m.index + i];
      if (!ch || !/\d/.test(ch.c)) continue;
      for (const [alt, p] of ch.alts) {
        if (!/^\d$/.test(alt) || p < 0.005) continue;
        const v = base.slice(0, i) + alt + base.slice(i + 1);
        out.push({ from: base, value: Number(v), score: p / ch.p });
      }
    }
  }
  return out;
}
/** Regroupe les morceaux de texte en lignes du ticket, de haut en bas puis de gauche à droite. */
export function groupRows(items) {
  const sorted = [...items].sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const it of sorted) {
    // On compare la hauteur attendue en tenant compte de l'inclinaison
    const row = rows.find((r) => {
      const dx = it.cx - r.cx;
      const expectedY = r.cy + Math.tan(r.angle) * dx;
      return Math.abs(it.cy - expectedY) < Math.min(it.thick, r.thick) * 0.55;
    });
    if (row) row.items.push(it);
    else rows.push({ cx: it.cx, cy: it.cy, thick: it.thick, angle: it.angle, items: [it] });
  }
  return rows
    .sort((a, b) => a.cy - b.cy)
    .map((r) => r.items.sort((a, b) => a.cx - b.cx).map((i) => i.text).join('    '));
}

/** Corrections fréquentes : 0 lu à la place de O dans les mots (« F0IN » -> « FOIN »). */
export function fixCommonConfusions(line) {
  return line
    .split(/(\s+)/)
    .map((tok) => {
      if ((tok.match(/[A-Za-z]/g) || []).length < 2) return tok;
      return tok.replace(/(?<=[A-Za-z])0(?=[A-Za-z]|$)|^0(?=[A-Za-z]{2})/g, 'O');
    })
    .join('');
}

/** Détection par bandes qui se chevauchent, chacune agrandie : aucun petit texte n'échappe. */
async function detectTiled(ort, det, canvas, onProgress, { maxZoom = 1, maxDetW = 1280, bandRatio = 1.5 } = {}) {
  const W = canvas.width, H = canvas.height;
  // Détection à la résolution native (réduite au-delà de 1280 px) ; le zoom se fait ligne par ligne à la lecture
  const zoom = Math.min(maxZoom, maxDetW / W);
  const band = Math.round(W * bandRatio);
  const overlap = Math.round(W * 0.25);
  const starts = [];
  for (let y = 0; ; y += band - overlap) {
    starts.push(Math.min(y, Math.max(0, H - band)));
    if (y + band >= H) break;
  }
  const all = [];
  const dc = document.createElement('canvas');
  const dctx = dc.getContext('2d', { willReadFrequently: true });
  for (let k = 0; k < starts.length; k++) {
    const y0 = starts[k];
    const h = Math.min(band, H - y0);
    const dw = Math.ceil((W * zoom) / 32) * 32, dh = Math.ceil((h * zoom) / 32) * 32;
    dc.width = dw; dc.height = dh;
    dctx.fillStyle = '#fff';
    dctx.fillRect(0, 0, dw, dh);
    dctx.drawImage(canvas, 0, y0, W, h, 0, 0, W * zoom, h * zoom);
    const out = await det.run({ [det.inputNames[0]]: toTensor(ort, dctx.getImageData(0, 0, dw, dh), 0, 1) });
    for (const b of findBoxes(out[det.outputNames[0]].data, dw, dh)) {
      all.push({ cx: b.cx / zoom, cy: y0 + b.cy / zoom, len: b.len / zoom, thick: b.thick / zoom, angle: b.angle });
    }
    onProgress(10 + Math.round(((k + 1) / starts.length) * 20), 'Repérage des lignes du ticket…');
  }
  // Doublons dans les zones de chevauchement : on garde le morceau le plus long (non coupé)
  all.sort((a, b) => b.len - a.len);
  const kept = [];
  for (const b of all) {
    const dup = kept.some((k) => {
      const ox = Math.min(b.cx + b.len / 2, k.cx + k.len / 2) - Math.max(b.cx - b.len / 2, k.cx - k.len / 2);
      const oy = Math.min(b.cy + b.thick / 2, k.cy + k.thick / 2) - Math.max(b.cy - b.thick / 2, k.cy - k.thick / 2);
      return ox > 0 && oy > 0 && (ox * oy) / Math.min(b.len * b.thick, k.len * k.thick) > 0.5;
    });
    if (!dup) kept.push(b);
  }
  return kept;
}

/** Découpe une ligne redressée et zoomée à 48 px de haut, avec variantes (marge, contraste). */
function cropLine(rctx, rc, canvas, b, { pad = 1, contrast = false } = {}) {
  const len = b.len * (1 + (pad - 1) * 0.3), thick = b.thick * pad;
  const H = 48;
  const W = Math.max(16, Math.min(1600, Math.round((len / thick) * H)));
  rc.width = W; rc.height = H;
  rctx.setTransform(1, 0, 0, 1, 0, 0);
  rctx.fillStyle = '#fff';
  rctx.fillRect(0, 0, W, H);
  rctx.translate(W / 2, H / 2);
  rctx.scale(W / len, H / thick);
  rctx.rotate(-b.angle);
  rctx.translate(-b.cx, -b.cy);
  rctx.drawImage(canvas, 0, 0);
  const img = rctx.getImageData(0, 0, W, H);
  if (contrast) {
    const d = img.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) hist[(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0]++;
    const n = W * H;
    let lo = 0, hi = 255, acc = 0;
    while (lo < 255 && (acc += hist[lo]) < n * 0.02) lo++;
    acc = 0;
    while (hi > 0 && (acc += hist[hi]) < n * 0.25) hi--; // le fond (papier) occupe beaucoup de place
    const r = Math.max(1, hi - lo);
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const v = Math.max(0, Math.min(255, ((g - lo) / r) * 255));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  return img;
}

/**
 * @param {HTMLCanvasElement} canvas image du ticket (recadrée, couleur, pleine définition)
 * @returns {Promise<{text: string, alternatives: Array<{from:string, value:number, score:number}>}>}
 */
export async function recognizeCanvas(canvas, onProgress = () => {}, detOptions = {}) {
  const { ort, det, rec, dict } = await engine(onProgress);
  onProgress(10, 'Repérage des lignes du ticket…');
  const boxes = await detectTiled(ort, det, canvas, onProgress, detOptions);

  const rc = document.createElement('canvas');
  const rctx = rc.getContext('2d', { willReadFrequently: true });
  const read = async (b, opt) => {
    const out = await rec.run({ [rec.inputNames[0]]: toTensor(ort, cropLine(rctx, rc, canvas, b, opt), 0.5, 0.5) });
    const t = out[rec.outputNames[0]];
    return ctcDecode(t.data, t.dims[1], t.dims[2], dict);
  };

  const items = [];
  const alternatives = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    let dec = await read(b);
    // Les prix (et les lignes douteuses) sont relus plusieurs fois avec d'autres réglages
    const hasPrice = /\d[.,]\d/.test(dec.text);
    if (hasPrice || (dec.conf < 0.85 && /\d/.test(dec.text))) {
      const variants = [dec, await read(b, { pad: 1.3 }), await read(b, { contrast: true }), await read(b, { pad: 1.15, contrast: true })];
      // Vote sur la valeur lue (« 6.79 », « 6.79e », « 6.79 电 » comptent pour la même lecture).
      // Une lecture au format prix complet l'emporte sur une lecture tronquée (« 45.9 », « 2499 »).
      const keyOf = (t) => {
        const m = [...t.matchAll(PRICE_RE)].pop();
        return m ? m[0].replace(',', '.') : t.replace(/[^0-9A-Za-z%.,/]+/g, '');
      };
      const votes = new Map();
      for (const v of variants) {
        const k = keyOf(v.text);
        votes.set(k, (votes.get(k) || 0) + v.conf + (/^\d{1,4}\.\d{2}$/.test(k) ? 0.5 : 0));
      }
      const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1]);
      const bestKey = ranked[0][0];
      // On garde le texte le plus propre parmi les lectures gagnantes (sans déchet en fin de ligne)
      dec = variants.filter((v) => keyOf(v.text) === bestKey)
        .sort((x, y) => (x.text.trim().length - y.text.trim().length) || (y.conf - x.conf))[0];
      // Les autres lectures et les chiffres hésitants deviennent des alternatives
      for (const v of variants) alternatives.push(...priceAlternatives(v));
      if (/^\d{1,4}\.\d{2}$/.test(bestKey)) {
        for (const [k, score] of ranked.slice(1)) {
          if (/^\d{1,4}\.\d{2}$/.test(k)) alternatives.push({ from: bestKey, value: Number(k), score: (score / ranked[0][1]) * 0.9 });
        }
      }
    }
    if (dec.text.trim() && dec.conf > 0.5) items.push({ ...b, text: dec.text.trim(), conf: dec.conf });
    if (i % 3 === 0) onProgress(30 + Math.round((i / boxes.length) * 68), 'Lecture du ticket…');
  }
  return { text: groupRows(items).map(fixCommonConfusions).join('\n'), alternatives };
}
