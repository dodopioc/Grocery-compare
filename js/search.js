// Recherche « intelligente » : on ne propose que les articles qui contiennent
// les lettres tapées, consécutives et dans cet ordre (jamais de correspondance floue).
// « cou » -> Courgette, Couscous, Coulommiers… mais jamais « McDonald's ».
import { normalize, words } from './text.js';

/**
 * Classe un nom par rapport à la requête. Plus le rang est bas, meilleure est la correspondance.
 * null = aucune correspondance.
 *  0 : le nom commence par la requête           (« cou » -> « Courgette »)
 *  1 : un des mots commence par la requête      (« cou » -> « Mini courgettes »)
 *  2 : chaque mot tapé débute un mot, dans l'ordre (« cou bio » -> « Courgette vrac bio »)
 *  3 : la suite de lettres apparaît dans le nom (« rgett » -> « Courgette »)
 */
export function matchRank(name, query) {
  const q = normalize(query);
  if (!q) return null;
  const n = normalize(name);
  if (n.startsWith(q)) return 0;
  const ws = words(name);
  const qws = words(query);
  if (qws.length === 1 && ws.some((w) => w.startsWith(qws[0]))) return 1;
  if (qws.length > 1) {
    let i = 0;
    for (const w of ws) {
      if (i < qws.length && w.startsWith(qws[i])) i++;
    }
    if (i === qws.length) return 2;
  }
  // Suite de lettres contiguës, espaces ignorés pour tolérer « courgettebio »
  if (n.includes(q) || n.replace(/ /g, '').includes(q.replace(/ /g, ''))) return 3;
  return null;
}

/**
 * @param {Array<{id:string,name:string}>} products
 * @returns {Array<{product, rank}>} triés par pertinence
 */
export function searchProducts(products, query, limit = 50) {
  const out = [];
  for (const p of products) {
    const r = matchRank(p.name, query);
    if (r !== null) out.push({ product: p, rank: r });
  }
  out.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.product.name.length - b.product.name.length ||
      a.product.name.localeCompare(b.product.name, 'fr'),
  );
  return out.slice(0, limit);
}

/** Position [début, fin) de la correspondance dans le nom affiché, pour la surbrillance. */
export function highlightRange(name, query) {
  const q = normalize(query);
  if (!q) return null;
  // On normalise caractère par caractère pour garder l'alignement des indices.
  const chars = [...name].map((c) => normalize(c) || ' ');
  const flat = chars.join('');
  let idx = -1;
  // Priorité à un début de mot
  const re = new RegExp('(^|[^a-z0-9])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const m = re.exec(flat);
  if (m) idx = m.index + m[1].length;
  else idx = flat.indexOf(q);
  if (idx < 0) return null;
  return [idx, idx + q.length];
}
