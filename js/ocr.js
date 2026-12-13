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

/** Préparation de l'image : réduction, niveaux de gris, contraste. */
export async function prepareImage(file, maxSide = 2000, enhance = true) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(async () => {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  });
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  if (enhance) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    // niveaux de gris + étirement du contraste
    let min = 255, max = 0;
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = g;
      if (g < min) min = g;
      if (g > max) max = g;
    }
    const range = Math.max(1, max - min);
    for (let i = 0; i < d.length; i += 4) {
      let v = ((d[i] - min) / range) * 255;
      v = v < 110 ? v * 0.6 : Math.min(255, v * 1.15);
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
  }
  return c;
}

/**
 * @param {File|Blob} file
 * @param {(pct:number, label:string)=>void} onProgress
 * @returns {Promise<string>} texte brut
 */
export async function recognize(file, onProgress = () => {}) {
  progressCb = (m) => {
    if (m.status === 'recognizing text') onProgress(Math.round(40 + m.progress * 60), 'Lecture du ticket…');
    else onProgress(Math.round((m.progress || 0) * 40), 'Préparation de la lecture…');
  };
  onProgress(2, 'Préparation de l\'image…');
  const canvas = await prepareImage(file);
  const worker = await getWorker();
  const { data } = await worker.recognize(canvas);
  onProgress(100, 'Terminé');
  return data.text;
}
