// Base de données locale (IndexedDB), stockée sur le téléphone.
// Tout est gardé en mémoire et réécrit après chaque modification : simple et
// largement suffisant pour des milliers d'achats.
import { normalize, prettyName, round2 } from './text.js';

const DB_NAME = 'comparo-courses';
const KEY = 'data';
let idb = null;
let data = null;

function empty() {
  return { version: 1, stores: [], products: [], purchases: [], receipts: [], aliases: {} };
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(key) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction('kv', 'readonly');
    const r = tx.objectStore('kv').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function idbPut(key, value) {
  return new Promise((resolve, reject) => {
    const tx = idb.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export async function load() {
  idb = await openIdb();
  data = (await idbGet(KEY)) || empty();
  data = { ...empty(), ...data };
  try { await navigator.storage?.persist?.(); } catch { /* facultatif */ }
  return data;
}

export async function save() {
  await idbPut(KEY, data);
}

export const get = () => data;

// ---------- Magasins ----------
export function storeLabel(s) {
  if (!s) return '?';
  return s.city ? `${s.name} — ${s.city}` : s.name;
}

export function findOrCreateStore({ name, city, address }) {
  const key = normalize(name) + '|' + normalize(city) + '|' + normalize(address);
  let s = data.stores.find((x) => normalize(x.name) + '|' + normalize(x.city) + '|' + normalize(x.address) === key);
  if (!s) {
    s = { id: uid(), name: name.trim(), city: (city || '').trim(), address: (address || '').trim() };
    data.stores.push(s);
  }
  return s;
}

// ---------- Articles ----------
export const productById = (id) => data.products.find((p) => p.id === id);
export const storeById = (id) => data.stores.find((s) => s.id === id);

export function productByName(name) {
  const n = normalize(name);
  return data.products.find((p) => normalize(p.name) === n);
}

/** Article déjà connu pour ce libellé de ticket (ou ce nom), sinon null. */
export function matchLabel(label) {
  const id = data.aliases[normalize(label)];
  if (id && productById(id)) return productById(id);
  return productByName(label) || productByName(prettyName(label)) || null;
}

// ---------- Tickets ----------
/**
 * @param {{storeId, date, total, lines: Array<{label, name, quantity, unit, unitPrice, total}>}} r
 * @returns {{receipt, created: number, updated: number}}
 */
export async function addReceipt({ storeId, date, total, lines }) {
  const receipt = { id: uid(), storeId, date, total: total ?? null, createdAt: new Date().toISOString() };
  let created = 0;
  let updated = 0;
  for (const l of lines) {
    const name = (l.name || prettyName(l.label)).trim();
    if (!name) continue;
    let product = productByName(name);
    if (!product) {
      product = { id: uid(), name, createdAt: receipt.createdAt };
      data.products.push(product);
      created++;
    } else updated++;
    if (l.label) data.aliases[normalize(l.label)] = product.id;
    data.purchases.push({
      id: uid(),
      productId: product.id,
      storeId,
      receiptId: receipt.id,
      date,
      label: l.label || name,
      quantity: Number(l.quantity) || 1,
      unit: l.unit || 'unité',
      unitPrice: round2(Number(l.unitPrice)),
      total: round2(Number(l.total)),
    });
  }
  data.receipts.push(receipt);
  await save();
  return { receipt, created, updated };
}

export async function deleteReceipt(id) {
  data.receipts = data.receipts.filter((r) => r.id !== id);
  data.purchases = data.purchases.filter((p) => p.receiptId !== id);
  cleanupOrphans();
  await save();
}

export async function deletePurchase(id) {
  data.purchases = data.purchases.filter((p) => p.id !== id);
  cleanupOrphans();
  await save();
}

function cleanupOrphans() {
  const used = new Set(data.purchases.map((p) => p.productId));
  data.products = data.products.filter((p) => used.has(p.id));
  for (const [k, v] of Object.entries(data.aliases)) if (!used.has(v)) delete data.aliases[k];
}

export async function renameProduct(id, name) {
  const target = productByName(name);
  if (target && target.id !== id) return mergeProducts(id, target.id);
  const p = productById(id);
  p.name = name.trim();
  await save();
  return p;
}

/** Fusionne l'article `fromId` dans `intoId` (achats et libellés de ticket). */
export async function mergeProducts(fromId, intoId) {
  for (const pu of data.purchases) if (pu.productId === fromId) pu.productId = intoId;
  for (const [k, v] of Object.entries(data.aliases)) if (v === fromId) data.aliases[k] = intoId;
  data.products = data.products.filter((p) => p.id !== fromId);
  await save();
  return productById(intoId);
}

export async function updateStore(id, fields) {
  Object.assign(storeById(id), fields);
  await save();
}

export async function deleteStore(id) {
  const receipts = data.receipts.filter((r) => r.storeId === id).map((r) => r.id);
  data.receipts = data.receipts.filter((r) => r.storeId !== id);
  data.purchases = data.purchases.filter((p) => p.storeId !== id && !receipts.includes(p.receiptId));
  data.stores = data.stores.filter((s) => s.id !== id);
  cleanupOrphans();
  await save();
}

// ---------- Comparaison ----------
/**
 * Achats d'un article regroupés par magasin, avec statistiques.
 * @returns {Array<{store, unit, purchases, last, min, max, avg, previous}>}
 */
export function comparison(productId) {
  const groups = new Map();
  for (const pu of data.purchases) {
    if (pu.productId !== productId) continue;
    const key = pu.storeId + '|' + pu.unit;
    if (!groups.has(key)) groups.set(key, { store: storeById(pu.storeId), unit: pu.unit, purchases: [] });
    groups.get(key).purchases.push(pu);
  }
  const rows = [...groups.values()].map((g) => {
    g.purchases.sort((a, b) => (a.date + (a.id)).localeCompare(b.date + (b.id)));
    const prices = g.purchases.map((p) => p.unitPrice);
    g.last = g.purchases[g.purchases.length - 1];
    g.previous = g.purchases.length > 1 ? g.purchases[g.purchases.length - 2] : null;
    g.min = Math.min(...prices);
    g.max = Math.max(...prices);
    g.avg = round2(prices.reduce((a, b) => a + b, 0) / prices.length);
    return g;
  });
  rows.sort((a, b) => a.unit.localeCompare(b.unit) || a.last.unitPrice - b.last.unitPrice);
  return rows;
}

// ---------- Sauvegarde ----------
export function exportJson() {
  return JSON.stringify({ app: 'comparo-courses', exportedAt: new Date().toISOString(), ...data }, null, 2);
}

export async function importJson(text) {
  const obj = JSON.parse(text);
  if (!Array.isArray(obj.products) || !Array.isArray(obj.purchases)) throw new Error('Fichier invalide');
  data = { ...empty(), stores: obj.stores || [], products: obj.products, purchases: obj.purchases, receipts: obj.receipts || [], aliases: obj.aliases || {} };
  await save();
}

export async function clearAll() {
  data = empty();
  await save();
}
