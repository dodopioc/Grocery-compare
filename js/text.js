// Outils de texte partagés (sans DOM, utilisables dans Node pour les tests).

/** Minuscules, sans accents, espaces normalisés. */
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .replace(/[^a-z0-9%.,/ -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Découpe en mots (lettres/chiffres uniquement). */
export function words(s) {
  return normalize(s).split(/[^a-z0-9]+/).filter(Boolean);
}

/** "COURGETTE VRAC" -> "Courgette vrac" */
export function prettyName(label) {
  const s = String(label ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "1,85" / "1.85" -> 1.85 */
export function toNumber(s) {
  if (typeof s === 'number') return s;
  const n = parseFloat(String(s).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function formatPrice(n) {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
}

export function unitLabel(unit) {
  if (unit === 'kg') return '€/kg';
  if (unit === 'l') return '€/L';
  return '€/unité';
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
