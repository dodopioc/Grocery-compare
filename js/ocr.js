// Lecture du ticket sur le téléphone, hors ligne (Tesseract, français).
let workerPromise = null;

function base() {
  return new URL('../vendor/tesseract/', import.meta.url).href;
}

async function loadScript(src) {
  if (window.Tesseract) return;
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Impossible de charger le module de lecture'));
    document.head.appendChild(s);
  });
}

let progressCb = () => {};

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(base() + 'tesseract.min.js');
      const worker = await window.Tesseract.createWorker('fra', 1, {
        workerPath: base() + 'worker.min.js',
        corePath: base() + 'core/',
        langPath: base() + 'lang',
        gzip: true,
        workerBlobURL: false,
        logger: (m) => progressCb(m),
      });
      await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '6' });
      return worker;
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Trouve le rectangle du ticket (papier clair et peu coloré) dans la photo. */
function findPaper(bmp) {
  const S = 400 / Math.max(bmp.width, bmp.height);
  const w = Math.max(1, Math.round(bmp.width * S)), h = Math.max(1, Math.round(bmp.height * S));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const col = new Float32Array(w), row = new Float32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
    if (mx > 140 && mx - mn < 40) { col[x]++; row[y]++; }
  }
  const span = (arr) => {
    const lim = Math.max(...arr) * 0.35;
    let a = 0, z = arr.length - 1;
    while (a < z && arr[a] < lim) a++;
    while (z > a && arr[z] < lim) z--;
    return [a, z];
  };
  const [x0, x1] = span(col), [y0, y1] = span(row);
  // Si la détection est douteuse (zone minuscule), on garde toute la photo
  if ((x1 - x0) < w * 0.15 || (y1 - y0) < h * 0.15) return { x: 0, y: 0, w: bmp.width, h: bmp.height };
  const m = 6;
  const x = Math.max(0, (x0 - m) / S), y = Math.max(0, (y0 - m) / S);
  return { x, y, w: Math.min(bmp.width, (x1 + m) / S) - x, h: Math.min(bmp.height, (y1 + m) / S) - y };
}

async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  }
}

/**
 * Préparation de l'image : recadrage sur le ticket, mise à l'échelle et, pour l'OCR,
 * seuillage adaptatif (gère ombres et plis du papier).
 */
export async function prepareImage(file, { targetWidth = 1400, maxHeight = 6000, binarize = true } = {}) {
  const bmp = await decode(file);
  const r = findPaper(bmp);
  const scale = Math.min(targetWidth / r.w, maxHeight / r.h, binarize ? 4 : 1);
  const w = Math.round(r.w * scale), h = Math.round(r.h * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, w, h);
  if (!binarize) return c;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  // Image intégrale pour la moyenne locale (méthode de Bradley)
  const W1 = w + 1;
  const I = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    for (let x = 0; x < w; x++) { rs += g[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + rs; }
  }
  const R = Math.max(8, Math.round(w / 24));
  for (let y = 0; y < h; y++) {
    const y1 = Math.max(0, y - R), y2 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x1 = Math.max(0, x - R), x2 = Math.min(w, x + R + 1);
      const mean = (I[y2 * W1 + x2] - I[y1 * W1 + x2] - I[y2 * W1 + x1] + I[y1 * W1 + x1]) / ((x2 - x1) * (y2 - y1));
      const px = g[y * w + x];
      const v = px < mean * 0.85 && mean - px > 20 ? 0 : 255;
      const k = (y * w + x) * 4;
      d[k] = d[k + 1] = d[k + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Lit le ticket : PaddleOCR (précis) ; Tesseract en secours si PaddleOCR ne peut pas tourner.
 * @param {File|Blob} file
 * @param {(pct:number, label:string)=>void} onProgress
 * @returns {Promise<{text: string, alternatives: Array}>} texte brut et lectures alternatives des prix
 */
export async function recognize(file, onProgress = () => {}) {
  onProgress(2, 'Préparation de l\'image…');
  try {
    // Photo en pleine définition, seulement recadrée sur le ticket (aucune compression)
    const canvas = await prepareImage(file, { targetWidth: 2000, maxHeight: 9000, binarize: false });
    const { recognizeCanvas } = await import('./paddle.js');
    const res = await recognizeCanvas(canvas, onProgress);
    onProgress(100, 'Terminé');
    return res;
  } catch (e) {
    console.warn('PaddleOCR indisponible, lecture de secours avec Tesseract', e);
    return { text: await recognizeTesseract(file, onProgress), alternatives: [] };
  }
}

async function recognizeTesseract(file, onProgress) {
  progressCb = (m) => {
    if (m.status === 'recognizing text') onProgress(Math.round(40 + m.progress * 60), 'Lecture du ticket…');
    else onProgress(Math.round((m.progress || 0) * 40), 'Préparation de la lecture…');
  };
  const canvas = await prepareImage(file);
  const worker = await getWorker();
  const { data } = await worker.recognize(canvas);
  onProgress(100, 'Terminé');
  return data.text;
}
