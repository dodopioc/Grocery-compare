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

function ctcDecode(data, steps, classes, dict) {
  let text = '', last = -1, conf = 0, cnt = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0, bv = -Infinity;
    const o = t * classes;
    for (let c = 0; c < classes; c++) if (data[o + c] > bv) { bv = data[o + c]; best = c; }
    if (best !== 0 && best !== last) { text += dict[best - 1] ?? ''; conf += bv; cnt++; }
    last = best;
  }
  return { text, conf: cnt ? conf / cnt : 0 };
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

/**
 * @param {HTMLCanvasElement} canvas image du ticket (recadrée, couleur, haute définition)
 * @returns {Promise<string>} texte, une ligne du ticket par ligne
 */
export async function recognizeCanvas(canvas, onProgress = () => {}) {
  const { ort, det, rec, dict } = await engine(onProgress);

  // 1. Détection sur une version réduite (multiples de 32)
  onProgress(25, 'Repérage des lignes du ticket…');
  const detW = Math.min(1280, Math.ceil(canvas.width / 32) * 32);
  const s = detW / canvas.width;
  const detH = Math.min(8000, Math.ceil((canvas.height * s) / 32) * 32);
  const dc = document.createElement('canvas');
  dc.width = detW; dc.height = detH;
  const dctx = dc.getContext('2d', { willReadFrequently: true });
  dctx.fillStyle = '#fff';
  dctx.fillRect(0, 0, detW, detH);
  dctx.drawImage(canvas, 0, 0, canvas.width * s, canvas.height * s);
  const detOut = await det.run({ [det.inputNames[0]]: toTensor(ort, dctx.getImageData(0, 0, detW, detH), 0, 1) });
  const prob = detOut[det.outputNames[0]].data;
  const boxes = findBoxes(prob, detW, detH);

  // 2. Reconnaissance de chaque morceau, redressé, dans l'image en pleine définition
  const items = [];
  const rc = document.createElement('canvas');
  const rctx = rc.getContext('2d', { willReadFrequently: true });
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    const len = b.len / s, thick = b.thick / s;
    const H = 48;
    const W = Math.max(16, Math.min(1600, Math.round((len / thick) * H)));
    rc.width = W; rc.height = H;
    rctx.setTransform(1, 0, 0, 1, 0, 0);
    rctx.fillStyle = '#fff';
    rctx.fillRect(0, 0, W, H);
    rctx.translate(W / 2, H / 2);
    rctx.scale(W / len, H / thick);
    rctx.rotate(-b.angle);
    rctx.translate(-b.cx / s, -b.cy / s);
    rctx.drawImage(canvas, 0, 0);
    const out = await rec.run({ [rec.inputNames[0]]: toTensor(ort, rctx.getImageData(0, 0, W, H), 0.5, 0.5) });
    const t = out[rec.outputNames[0]];
    const { text, conf } = ctcDecode(t.data, t.dims[1], t.dims[2], dict);
    if (text.trim() && conf > 0.5) items.push({ ...b, text: text.trim(), conf });
    if (i % 4 === 0) onProgress(30 + Math.round((i / boxes.length) * 68), 'Lecture du ticket…');
  }
  return groupRows(items).map(fixCommonConfusions).join('\n');
}
