// Lecture « IA » facultative du ticket via l'API Claude (plus précise que l'OCR local).
// Nécessite une clé API personnelle, stockée uniquement sur le téléphone.
import { prepareImage } from './ocr.js';
import { prettyName, round2 } from './text.js';

const KEY_STORAGE = 'comparo.anthropicKey';
export const MODEL = 'claude-opus-5-5';

export const getApiKey = () => localStorage.getItem(KEY_STORAGE) || '';
export const setApiKey = (k) => (k ? localStorage.setItem(KEY_STORAGE, k.trim()) : localStorage.removeItem(KEY_STORAGE));

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['store_name', 'date', 'total', 'items'],
  properties: {
    store_name: { type: 'string' },
    date: { type: 'string', description: 'AAAA-MM-JJ, ou chaîne vide si absente' },
    total: { type: 'number' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'name', 'quantity', 'unit', 'unit_price', 'total'],
        properties: {
          label: { type: 'string', description: 'Libellé exact imprimé sur le ticket' },
          name: { type: 'string', description: 'Nom lisible et générique de l\'article, en français' },
          quantity: { type: 'number' },
          unit: { type: 'string', enum: ['kg', 'unité', 'l'] },
          unit_price: { type: 'number', description: 'Prix au kg, au litre ou à l\'unité tel qu\'imprimé' },
          total: { type: 'number', description: 'Montant payé pour la ligne, remises déduites' },
        },
      },
    },
  },
};

const PROMPT = `Voici la photo d'un ticket de caisse de supermarché français.
Extrais chaque article acheté.
- "label" : le libellé exactement comme imprimé.
- "name" : un nom clair et générique (ex. "COURG VRAC" -> "Courgette"), sans marque inutile, première lettre en majuscule.
- Si le ticket indique un poids et un prix au kilo, unit = "kg", quantity = le poids, unit_price = le prix au kg.
- Sinon unit = "unité", quantity = le nombre d'articles, unit_price = le prix unitaire.
- Déduis les remises de l'article concerné. Ignore les totaux, TVA, paiements et lignes de fidélité.
- Montants en euros, nombres décimaux avec un point.`;

async function toBase64Jpeg(file) {
  const canvas = await prepareImage(file, { targetWidth: 1400, maxHeight: 4000, binarize: false });
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** @returns {Promise<{items, total, date, storeName}>} même forme que parseReceipt */
export async function readReceiptWithClaude(file, onProgress = () => {}) {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Aucune clé API renseignée (onglet Réglages).');
  onProgress(10, 'Préparation de l\'image…');
  const data = await toBase64Jpeg(file);
  const { default: Anthropic } = await import('../vendor/anthropic-sdk.mjs');
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  onProgress(30, 'Lecture par l\'IA…');
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
            { type: 'text', text: PROMPT },
          ],
        },
      ],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Clé API refusée. Vérifiez-la dans Réglages.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Trop de demandes, réessayez dans un instant.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('Pas de connexion internet.');
    if (e instanceof Anthropic.APIError) throw new Error(`Erreur de l'API (${e.status ?? '?'}) : ${e.message}`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new Error('L\'IA n\'a pas pu lire ce ticket.');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = JSON.parse(text);
  onProgress(100, 'Terminé');
  return {
    storeName: parsed.store_name || '',
    date: /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : null,
    total: Number.isFinite(parsed.total) ? parsed.total : null,
    items: parsed.items
      .filter((it) => it.total > 0)
      .map((it) => ({
        label: it.label,
        name: prettyName(it.name || it.label),
        quantity: it.quantity || 1,
        unit: it.unit || 'unité',
        unitPrice: round2(it.unit_price || it.total),
        total: round2(it.total),
      })),
  };
}
