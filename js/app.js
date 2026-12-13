import * as db from './db.js';
import { parseReceipt } from './parser.js';
import { correctWithTotal } from './verify.js';
import { searchProducts, highlightRange } from './search.js';
import { drawPriceChart } from './chart.js';
import { formatPrice, formatDate, unitLabel, normalize, prettyName, round2, toNumber } from './text.js';

const $ = (sel) => document.querySelector(sel);

/** Création d'élément sûre (textContent, jamais innerHTML pour les données). */
function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ================= Navigation =================
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.id !== 'view-' + name));
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $('#title').textContent = $('#view-' + name).dataset.title;
  if (name === 'compare') renderSearch();
  if (name === 'history') renderHistory();
  if (name === 'settings') renderSettings();
  if (name === 'scan') refreshStoreSelect();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbar button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

// ================= Scanner =================
const scan = { lines: [], rawText: '', ticketTotal: null, dateTouched: false };

function refreshStoreSelect() {
  const sel = $('#store-select');
  const current = sel.value || localStorage.getItem('comparo.lastStore') || '';
  sel.innerHTML = '';
  const stores = [...db.get().stores].sort((a, b) => db.storeLabel(a).localeCompare(db.storeLabel(b), 'fr'));
  for (const s of stores) sel.append(h('option', { value: s.id }, db.storeLabel(s) + (s.address ? ` (${s.address})` : '')));
  sel.append(h('option', { value: '__new' }, '＋ Nouveau magasin…'));
  sel.value = stores.some((s) => s.id === current) ? current : stores.length ? stores[0].id : '__new';
  $('#new-store-fields').hidden = sel.value !== '__new';
  const names = [...new Set(db.get().stores.map((s) => s.name))];
  $('#store-names').replaceChildren(...names.map((n) => h('option', { value: n })));
  $('#ai-toggle-line').hidden = !localStorage.getItem('comparo.anthropicKey');
  $('#use-ai').checked = localStorage.getItem('comparo.useAi') === '1';
}
$('#store-select').addEventListener('change', (e) => ($('#new-store-fields').hidden = e.target.value !== '__new'));
$('#receipt-date').value = today();
$('#receipt-date').addEventListener('change', () => (scan.dateTouched = true));
$('#use-ai').addEventListener('change', (e) => localStorage.setItem('comparo.useAi', e.target.checked ? '1' : '0'));

function selectedStore() {
  const v = $('#store-select').value;
  if (v !== '__new') return db.storeById(v);
  const name = $('#store-name').value.trim();
  if (!name) return null;
  return { id: null, name, city: $('#store-city').value.trim(), address: $('#store-address').value.trim() };
}

function checkStore() {
  const s = selectedStore();
  if (!s) {
    toast('Indiquez d\'abord le nom du magasin.');
    $('#store-name').focus();
    return false;
  }
  if (!s.id && !s.city && !s.address) {
    toast('Indiquez la ville ou l\'adresse du magasin.');
    $('#store-city').focus();
    return false;
  }
  return true;
}

async function handlePhoto(file) {
  if (!file) return;
  if (!checkStore()) return;
  $('#progress-card').hidden = false;
  $('#photo-preview').src = URL.createObjectURL(file);
  const setProgress = (pct, label) => {
    $('#progress-bar').style.width = pct + '%';
    $('#progress-label').textContent = label;
  };
  try {
    let result;
    const usedAi = $('#use-ai').checked && !$('#ai-toggle-line').hidden;
    scan.usedAi = usedAi;
    if (usedAi) {
      const { readReceiptWithClaude } = await import('./ai.js');
      result = await readReceiptWithClaude(file, setProgress);
      scan.rawText = '(lecture par l\'IA)';
    } else {
      const { recognize } = await import('./ocr.js');
      const { text, alternatives } = await recognize(file, setProgress);
      scan.rawText = text;
      result = parseReceipt(text);
      // Vérification par le total : corrige les chiffres mal lus
      const fixed = correctWithTotal(result.items, result.total, alternatives);
      result.items = fixed.items;
      if (fixed.corrected) toast(`${fixed.corrected} prix corrigé(s) grâce au total du ticket`, 4000);
    }
    if (result.date && !scan.dateTouched) $('#receipt-date').value = result.date;
    scan.ticketTotal = result.total;
    if (!result.items.length) toast('Aucun article reconnu : ajoutez-les à la main ou reprenez la photo.', 4000);
    startReview(result.items);
  } catch (e) {
    console.error(e);
    setProgress(0, '');
    toast('Erreur : ' + e.message, 5000);
  }
}
$('#photo-camera').addEventListener('change', (e) => { handlePhoto(e.target.files[0]); e.target.value = ''; });
$('#photo-gallery').addEventListener('change', (e) => { handlePhoto(e.target.files[0]); e.target.value = ''; });
$('#manual-entry').addEventListener('click', () => {
  if (!checkStore()) return;
  scan.rawText = '';
  scan.ticketTotal = null;
  startReview([{ label: '', name: '', quantity: 1, unit: 'unité', unitPrice: NaN, total: NaN }]);
});

function startReview(items) {
  scan.lines = items.map((it) => {
    const known = it.label ? db.matchLabel(it.label) || db.matchLabel(it.name || '') : null;
    return { ...it, name: known ? known.name : it.name || prettyName(it.label) };
  });
  const s = selectedStore();
  $('#review-store').textContent = `🏪 ${db.storeLabel(s)}${s.address ? ' · ' + s.address : ''} — ${formatDate($('#receipt-date').value)}`;
  $('#product-names').replaceChildren(...db.get().products.map((p) => h('option', { value: p.name })));
  $('#raw-text').textContent = scan.rawText;
  $('#raw-text-box').hidden = !scan.rawText;
  renderHint(items);
  $('#scan-step1').hidden = true;
  $('#scan-step2').hidden = false;
  $('#progress-card').hidden = true;
  renderLines();
  window.scrollTo(0, 0);
}

/** Lecture locale douteuse : on le dit et on propose des solutions. */
function renderHint(items) {
  const box = $('#review-hint');
  const sum = round2(items.reduce((a, l) => a + (Number.isFinite(l.total) ? l.total : 0), 0));
  const t = scan.ticketTotal;
  const poor = scan.rawText && !scan.usedAi &&
    (items.length < 2 || (Number.isFinite(t) && t > 0 && Math.abs(t - sum) / t > 0.15));
  box.hidden = !poor;
  if (!poor) return;
  const hasKey = !!localStorage.getItem('comparo.anthropicKey');
  box.replaceChildren(
    h('p', {}, h('strong', {}, '⚠️ Lecture probablement incomplète'),
      Number.isFinite(t) ? ` : ${formatPrice(sum)} lus sur ${formatPrice(t)} au total.` : '.'),
    h('p', {}, 'Certaines lignes n\'ont pas pu être lues. Complétez-les à la main avec « Ajouter une ligne », ou reprenez la photo : '
      + 'ticket bien à plat, en pleine lumière sans ombre, cadré en entier au plus près, et net (touchez l\'écran pour faire la mise au point).'),
    hasKey
      ? h('p', {}, 'Vous pouvez aussi cocher « Lecture par l\'IA » avant de reprendre la photo.')
      : null,
  );
}

function renderLines() {
  const box = $('#review-lines');
  box.replaceChildren(...scan.lines.map((l, i) => lineEditor(l, i)));
  updateSum();
}

function lineEditor(l, i) {
  const badge = h('span', { class: 'badge' });
  const updateBadge = () => {
    const known = l.name && db.productByName(l.name);
    badge.className = 'badge ' + (known ? 'known' : 'new');
    badge.textContent = known ? 'Déjà connu' : 'Nouvel article';
  };
  updateBadge();
  const num = (v, money) => (Number.isFinite(v) ? (money ? v.toFixed(2) : String(v)).replace('.', ',') : '');
  const field = (lbl, key, attrs = {}) =>
    h('label', {}, lbl, h('input', {
      inputmode: 'decimal', value: num(l[key], key !== 'quantity'), ...attrs,
      oninput: (e) => {
        l[key] = toNumber(e.target.value);
        if (key !== 'total' && Number.isFinite(l.quantity) && Number.isFinite(l.unitPrice)) {
          l.total = round2(l.quantity * l.unitPrice);
          totalInput.value = num(l.total, true);
        }
        updateSum();
      },
    }));
  const totalLabel = field('Total €', 'total');
  const totalInput = totalLabel.querySelector('input');
  return h('div', { class: 'line' },
    h('div', { class: 'line-head' },
      h('input', { value: l.name, placeholder: 'Nom de l\'article', list: 'product-names', 'aria-label': 'Nom de l\'article',
        oninput: (e) => { l.name = e.target.value; updateBadge(); } }),
      h('button', { class: 'btn del', title: 'Supprimer la ligne', 'aria-label': 'Supprimer la ligne',
        onclick: () => { scan.lines.splice(i, 1); renderLines(); } }, '✕'),
    ),
    h('div', { class: 'line-meta' }, h('span', { class: 'line-label' }, l.label ? 'Ticket : ' + l.label : ''), badge),
    l.corrected ? h('div', { class: 'line-fix' }, `✔ Prix corrigé grâce au total (lu ${formatPrice(l.corrected)})`) : null,
    h('div', { class: 'line-grid' },
      field('Quantité', 'quantity'),
      h('label', {}, 'Unité', h('select', { onchange: (e) => (l.unit = e.target.value) },
        ...['unité', 'kg', 'l'].map((u) => h('option', { value: u, selected: l.unit === u }, u === 'unité' ? 'pièce' : u)))),
      field('Prix / unité €', 'unitPrice'),
      totalLabel,
    ),
  );
}

function updateSum() {
  const sum = scan.lines.reduce((a, l) => a + (Number.isFinite(l.total) ? l.total : 0), 0);
  $('#lines-sum').textContent = formatPrice(round2(sum));
  const t = scan.ticketTotal;
  $('#ticket-total-line').textContent = Number.isFinite(t)
    ? `Total imprimé sur le ticket : ${formatPrice(t)}` + (Math.abs(t - sum) > 0.05 ? ' — écart, vérifiez les lignes' : ' ✓')
    : '';
}

$('#add-line').addEventListener('click', () => {
  scan.lines.push({ label: '', name: '', quantity: 1, unit: 'unité', unitPrice: NaN, total: NaN });
  renderLines();
  const inputs = document.querySelectorAll('#review-lines .line-head input');
  inputs[inputs.length - 1]?.focus();
});

function resetScan() {
  scan.lines = [];
  scan.dateTouched = false;
  $('#receipt-date').value = today();
  $('#scan-step1').hidden = false;
  $('#scan-step2').hidden = true;
  $('#scan-step3').hidden = true;
  $('#progress-card').hidden = true;
  $('#store-name').value = $('#store-city').value = $('#store-address').value = '';
  refreshStoreSelect();
}
$('#cancel-review').addEventListener('click', () => { if (confirm('Abandonner ce ticket ?')) resetScan(); });
$('#new-receipt').addEventListener('click', resetScan);

$('#save-receipt').addEventListener('click', async () => {
  const lines = scan.lines
    .map((l) => ({ ...l, name: l.name.trim() }))
    .filter((l) => l.name && Number.isFinite(l.total) && l.total > 0);
  if (!lines.length) return toast('Aucune ligne valide à enregistrer.');
  for (const l of lines) {
    if (!Number.isFinite(l.quantity) || l.quantity <= 0) l.quantity = 1;
    if (!Number.isFinite(l.unitPrice) || l.unitPrice <= 0) l.unitPrice = round2(l.total / l.quantity);
  }
  let store = selectedStore();
  if (!store.id) store = db.findOrCreateStore(store);
  localStorage.setItem('comparo.lastStore', store.id);
  const date = $('#receipt-date').value || today();
  const { created, updated } = await db.addReceipt({ storeId: store.id, date, total: scan.ticketTotal, lines });
  $('#save-summary').textContent =
    `${lines.length} article(s) enregistré(s) chez ${db.storeLabel(store)} : ${created} nouveau(x), ${updated} déjà connu(s) avec un nouveau prix.`;
  renderInsights(lines, store);
  $('#scan-step2').hidden = true;
  $('#scan-step3').hidden = false;
  window.scrollTo(0, 0);
});

/** Après enregistrement : où chaque article aurait-il été moins cher ? */
function renderInsights(lines, store) {
  const out = [];
  for (const l of lines) {
    const p = db.productByName(l.name);
    if (!p) continue;
    const rows = db.comparison(p.id).filter((r) => r.unit === l.unit && r.store && r.store.id !== store.id);
    if (!rows.length) continue;
    const best = rows.reduce((a, b) => (b.last.unitPrice < a.last.unitPrice ? b : a));
    const diff = round2(l.unitPrice - best.last.unitPrice);
    const go = () => { showView('compare'); openProduct(p.id); };
    if (diff > 0.005) {
      out.push(h('div', { class: 'insight cheaper', onclick: go },
        h('strong', {}, p.name), ` : ${formatPrice(diff)} ${unitLabel(l.unit).replace('€', '')} moins cher chez ${db.storeLabel(best.store)} (${formatPrice(best.last.unitPrice)}).`));
    } else {
      out.push(h('div', { class: 'insight best', onclick: go }, h('strong', {}, p.name), ' : meilleur prix connu 👍'));
    }
  }
  $('#save-insights').replaceChildren(...(out.length ? [h('h2', {}, 'Comparaison avec vos autres magasins'), ...out] : []));
}

// ================= Comparer =================
let currentProduct = null;
const openStores = new Set();

function productSub(p) {
  const pu = db.get().purchases.filter((x) => x.productId === p.id);
  const stores = new Set(pu.map((x) => x.storeId)).size;
  return `${pu.length} achat(s) · ${stores} magasin(s)`;
}

function highlighted(name, q) {
  const r = highlightRange(name, q);
  if (!r) return [name];
  return [name.slice(0, r[0]), h('mark', {}, name.slice(r[0], r[1])), name.slice(r[1])];
}

function renderSearch() {
  const q = $('#search').value;
  const box = $('#search-results');
  $('#product-detail').hidden = true;
  box.hidden = false;
  const products = db.get().products;
  if (!products.length) {
    box.replaceChildren(h('div', { class: 'empty' }, 'Aucun article pour l\'instant.', h('br'), 'Scannez un premier ticket pour commencer la comparaison.'));
    return;
  }
  if (!normalize(q)) {
    const all = [...products].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    box.replaceChildren(
      h('p', { class: 'muted small' }, `${all.length} article(s) dans votre base`),
      ...all.map((p) => resultBtn(p, '')),
    );
    return;
  }
  const res = searchProducts(products, q);
  if (!res.length) {
    box.replaceChildren(h('div', { class: 'empty' },
      h('strong', {}, `« ${q.trim()} »`), h('br'),
      'Cet article n\'a encore jamais été ajouté à la comparaison.'));
    return;
  }
  box.replaceChildren(...res.map((r) => resultBtn(r.product, q)));
}

function resultBtn(p, q) {
  return h('button', { class: 'result', onclick: () => openProduct(p.id) },
    h('span', {}, h('span', {}, ...highlighted(p.name, q)), h('br'), h('span', { class: 'sub' }, productSub(p))),
    h('span', { 'aria-hidden': 'true' }, '›'));
}

$('#search').addEventListener('input', () => { currentProduct = null; renderSearch(); });

function openProduct(id) {
  currentProduct = id;
  openStores.clear();
  renderProduct();
}

function renderProduct() {
  const p = db.productById(currentProduct);
  if (!p) { renderSearch(); return; }
  $('#search-results').hidden = true;
  const box = $('#product-detail');
  box.hidden = false;
  const rows = db.comparison(p.id);
  const units = [...new Set(rows.map((r) => r.unit))];
  const content = [
    h('div', { class: 'detail-head' },
      h('button', { class: 'btn', 'aria-label': 'Retour', onclick: () => { currentProduct = null; renderSearch(); } }, '‹'),
      h('h2', {}, p.name),
      h('button', { class: 'btn', 'aria-label': 'Renommer ou fusionner', title: 'Renommer / fusionner', onclick: () => editProduct(p) }, '✏️'),
    ),
    h('p', { class: 'muted small' }, 'Touchez un magasin pour voir l\'évolution du prix.'),
  ];
  for (const u of units) {
    const group = rows.filter((r) => r.unit === u);
    if (units.length > 1) content.push(h('div', { class: 'unit-title' }, `Prix ${unitLabel(u)}`));
    const bestPrice = Math.min(...group.map((r) => r.last.unitPrice));
    for (const r of group) content.push(...storeRow(r, group.length > 1 && r.last.unitPrice === bestPrice));
  }
  box.replaceChildren(...content);
  // Graphiques des panneaux ouverts (après insertion dans le DOM, pour connaître la largeur)
  box.querySelectorAll('.chart-box').forEach((c) => {
    const r = rows.find((x) => x.store.id + '|' + x.unit === c.dataset.key);
    drawPriceChart(c, r.purchases, unitLabel(r.unit));
  });
}

function storeRow(r, isBest) {
  const key = r.store.id + '|' + r.unit;
  const open = openStores.has(key);
  const n = r.purchases.length;
  let trend = null;
  if (r.previous) {
    const d = round2(r.last.unitPrice - r.previous.unitPrice);
    trend = d > 0 ? h('span', { class: 'trend up' }, `▲ +${formatPrice(d)}`)
      : d < 0 ? h('span', { class: 'trend down' }, `▼ ${formatPrice(d)}`)
        : h('span', { class: 'trend muted' }, '= stable');
  }
  const row = h('button', { class: 'store-row' + (isBest ? ' best' : ''), 'aria-expanded': open ? 'true' : 'false',
    onclick: () => { open ? openStores.delete(key) : openStores.add(key); renderProduct(); } },
    h('span', { class: 'name' }, db.storeLabel(r.store), ' ', isBest ? h('span', { class: 'badge best' }, 'Le moins cher') : null),
    h('span', { class: 'price' }, formatPrice(r.last.unitPrice), h('span', { class: 'muted small' }, ' ' + unitLabel(r.unit).replace('€', ''))),
    h('span', { class: 'meta' }, `Dernier achat le ${formatDate(r.last.date)} · ${n} achat${n > 1 ? 's' : ''}`
      + (n > 1 ? ` · min ${formatPrice(r.min)} / max ${formatPrice(r.max)}` : '')),
    trend || h('span'),
    h('span', { class: 'chev' }, open ? '▾ Masquer le graphique' : '▸ Voir l\'évolution du prix'),
  );
  if (!open) return [row];
  const panel = h('div', { class: 'store-panel' },
    r.store.address ? h('p', { class: 'muted small' }, '📍 ' + r.store.address + (r.store.city ? ', ' + r.store.city : '')) : null,
    n < 2 ? h('p', { class: 'muted small' }, 'Un seul achat pour l\'instant : la courbe se construira au fil des tickets.') : null,
    h('div', { class: 'chart-box', 'data-key': key }),
    h('table', { class: 'purchases' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Qté'), h('th', {}, unitLabel(r.unit)), h('th', {}, 'Payé'))),
      h('tbody', {}, ...[...r.purchases].reverse().map((pu) => h('tr', {},
        h('td', {}, formatDate(pu.date)),
        h('td', {}, pu.unit === 'kg' ? `${String(pu.quantity).replace('.', ',')} kg` : String(pu.quantity).replace('.', ',')),
        h('td', {}, formatPrice(pu.unitPrice)),
        h('td', {}, formatPrice(pu.total)))))),
  );
  return [row, panel];
}

async function editProduct(p) {
  const name = prompt('Nouveau nom de l\'article.\nAstuce : tapez le nom exact d\'un autre article pour les fusionner.', p.name);
  if (!name || !name.trim() || name.trim() === p.name) return;
  const other = db.productByName(name);
  if (other && other.id !== p.id && !confirm(`« ${other.name} » existe déjà. Fusionner les deux articles ?`)) return;
  const res = await db.renameProduct(p.id, name.trim());
  currentProduct = res.id;
  renderProduct();
  toast(other && other.id !== p.id ? 'Articles fusionnés' : 'Article renommé');
}

// ================= Historique =================
function renderHistory() {
  const box = $('#history-list');
  const receipts = [...db.get().receipts].sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  if (!receipts.length) {
    box.replaceChildren(h('div', { class: 'empty' }, 'Aucun ticket enregistré.'));
    return;
  }
  box.replaceChildren(...receipts.map((r) => {
    const items = db.get().purchases.filter((p) => p.receiptId === r.id);
    const sum = round2(items.reduce((a, p) => a + p.total, 0));
    return h('details', { class: 'receipt' },
      h('summary', {},
        h('span', {}, h('strong', {}, db.storeLabel(db.storeById(r.storeId))), h('br'),
          h('span', { class: 'muted small' }, `${formatDate(r.date)} · ${items.length} article(s)`)),
        h('strong', {}, formatPrice(sum))),
      h('div', { class: 'body' },
        h('table', { class: 'purchases' },
          h('tbody', {}, ...items.map((p) => h('tr', {},
            h('td', {}, db.productById(p.productId)?.name || p.label),
            h('td', {}, `${String(p.quantity).replace('.', ',')}${p.unit === 'kg' ? ' kg' : p.unit === 'l' ? ' L' : ''}`),
            h('td', {}, formatPrice(p.unitPrice) + (p.unit === 'kg' ? '/kg' : '')),
            h('td', {}, formatPrice(p.total)))))),
        h('button', { class: 'btn danger link', onclick: async () => {
          if (!confirm('Supprimer ce ticket et ses prix ?')) return;
          await db.deleteReceipt(r.id);
          renderHistory();
          toast('Ticket supprimé');
        } }, 'Supprimer ce ticket')));
  }));
}

// ================= Réglages =================
function renderSettings() {
  const d = db.get();
  const list = $('#stores-list');
  if (!d.stores.length) list.replaceChildren(h('p', { class: 'muted small' }, 'Aucun magasin. Il sera créé lors de votre premier ticket.'));
  else list.replaceChildren(...d.stores.map((s) => h('div', { class: 'store-item' },
    h('span', {}, h('strong', {}, s.name), h('br'), h('span', { class: 'muted small' }, [s.address, s.city].filter(Boolean).join(', '))),
    h('span', {},
      h('button', { class: 'btn link', onclick: async () => {
        const name = prompt('Nom du magasin', s.name); if (name == null) return;
        const city = prompt('Ville', s.city || ''); if (city == null) return;
        const address = prompt('Adresse (facultatif)', s.address || ''); if (address == null) return;
        await db.updateStore(s.id, { name: name.trim() || s.name, city: city.trim(), address: address.trim() });
        renderSettings();
      } }, 'Modifier'), ' ',
      h('button', { class: 'btn link danger', onclick: async () => {
        if (!confirm(`Supprimer « ${db.storeLabel(s)} » et tous ses tickets ?`)) return;
        await db.deleteStore(s.id);
        renderSettings();
      } }, 'Supprimer')))));
  $('#api-key').value = localStorage.getItem('comparo.anthropicKey') ? '••••••••••••' : '';
  $('#stats').textContent = `${d.products.length} article(s), ${d.purchases.length} prix, ${d.receipts.length} ticket(s), ${d.stores.length} magasin(s).`;
}

$('#save-key').addEventListener('click', async () => {
  const v = $('#api-key').value.trim();
  if (!v || v.startsWith('•')) return toast('Collez votre clé API.');
  const { setApiKey } = await import('./ai.js');
  setApiKey(v);
  localStorage.setItem('comparo.useAi', '1');
  renderSettings();
  toast('Clé enregistrée : la lecture par l\'IA est activée.');
});
$('#remove-key').addEventListener('click', async () => {
  const { setApiKey } = await import('./ai.js');
  setApiKey('');
  localStorage.setItem('comparo.useAi', '0');
  renderSettings();
  toast('Clé supprimée');
});
$('#export').addEventListener('click', () => {
  const blob = new Blob([db.exportJson()], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `comparo-courses-${today()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
});
$('#import').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (!confirm('Remplacer toutes les données actuelles par celles du fichier ?')) return;
  try { await db.importJson(await f.text()); renderSettings(); toast('Données importées'); }
  catch (err) { toast('Import impossible : ' + err.message); }
});
$('#clear-all').addEventListener('click', async () => {
  if (!confirm('Effacer définitivement tous les tickets, articles et magasins ?')) return;
  await db.clearAll();
  renderSettings();
  toast('Données effacées');
});

// Installation (Android / Chrome)
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('#install-btn').hidden = false; });
$('#install-btn').addEventListener('click', async () => { if (installEvent) { installEvent.prompt(); installEvent = null; $('#install-btn').hidden = true; } });

window.addEventListener('resize', () => { if (currentProduct && !$('#product-detail').hidden) renderProduct(); });

// ================= Démarrage =================
(async () => {
  await db.load();
  refreshStoreSelect();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
  window.__app = { db, showView, openProduct }; // pour les tests
})();
