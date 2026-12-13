// Tests sans dépendance : node tests/run.mjs
import assert from 'node:assert/strict';
import { parseReceipt } from '../js/parser.js';
import { searchProducts, matchRank, highlightRange } from '../js/search.js';

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ', name); }
  catch (e) { failed++; console.log('FAIL ', name, '\n', e.message); }
}

const ticket = `
INTERMARCHE SUPER
12 RUE DE LA REPUBLIQUE 69002 LYON
TEL 04 78 00 00 00
13/12/2026 10:42  CAISSE 3
COURGETTE VRAC
  0,535 kg x 2,49 EUR/kg        1,33
TOMATE GRAPPE               2,15 A
  0,862 kg x 2,49 €/kg
YAOURT NATURE X4   2 x 1,25   2,50
BAGUETTE TRADITION          1,10
REMISE FIDELITE            -0,20
LAIT DEMI-ECREME 1L
     3 x 1,05
PAIN DE MIE
1,89
SOUS-TOTAL                  9,03
TOTAL                       9,03
CB                          9,03
TVA 5,5%                    0,47
MERCI DE VOTRE VISITE
`;

test('parse le ticket type', () => {
  const r = parseReceipt(ticket);
  assert.equal(r.date, '2026-12-13');
  assert.equal(r.total, 9.03);
  const byName = Object.fromEntries(r.items.map((i) => [i.label, i]));
  assert.deepEqual(Object.keys(byName), [
    'COURGETTE VRAC', 'TOMATE GRAPPE', 'YAOURT NATURE X4', 'BAGUETTE TRADITION', 'LAIT DEMI-ECREME 1L', 'PAIN DE MIE',
  ]);
  assert.deepEqual(
    [byName['COURGETTE VRAC'].quantity, byName['COURGETTE VRAC'].unit, byName['COURGETTE VRAC'].unitPrice, byName['COURGETTE VRAC'].total],
    [0.535, 'kg', 2.49, 1.33],
  );
  assert.equal(byName['TOMATE GRAPPE'].unit, 'kg');
  assert.equal(byName['TOMATE GRAPPE'].total, 2.15);
  assert.deepEqual([byName['YAOURT NATURE X4'].quantity, byName['YAOURT NATURE X4'].unitPrice], [2, 1.25]);
  assert.equal(byName['BAGUETTE TRADITION'].total, 0.9); // remise déduite
  assert.deepEqual([byName['LAIT DEMI-ECREME 1L'].quantity, byName['LAIT DEMI-ECREME 1L'].unitPrice, byName['LAIT DEMI-ECREME 1L'].total], [3, 1.05, 3.15]);
  assert.equal(byName['PAIN DE MIE'].total, 1.89);
  assert.equal(byName['PAIN DE MIE'].unitPrice, 1.89);
});

test('poids sur la même ligne que le libellé', () => {
  const r = parseReceipt('COURGETTE BIO 0.420kg x 3.20€/kg 1.34');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].label, 'COURGETTE BIO');
  assert.equal(r.items[0].unitPrice, 3.2);
  assert.equal(r.items[0].unit, 'kg');
});

test('un article nommé "promo" n\'est pas une remise', () => {
  const r = parseReceipt('PATES 1,00\nPOIVRON PROMO 1,50');
  assert.equal(r.items.length, 2);
});

const products = ['Courgette vrac', "McDonald's menu", 'Couscous', 'Mini courgettes', 'Écouteurs', 'Coulommiers', 'Tomate']
  .map((name, i) => ({ id: String(i), name }));

test('recherche « cou » : pas de McDonald\'s, ordre pertinent', () => {
  const names = searchProducts(products, 'cou').map((r) => r.product.name);
  assert.ok(!names.includes("McDonald's menu"));
  assert.deepEqual(names.slice(0, 3), ['Couscous', 'Coulommiers', 'Courgette vrac']);
  assert.ok(names.includes('Mini courgettes'));
  assert.ok(names.includes('Écouteurs')); // contient « cou » à la suite
  assert.ok(names.indexOf('Mini courgettes') < names.indexOf('Écouteurs'));
});

test('recherche insensible aux accents et multi-mots', () => {
  assert.equal(matchRank('Écouteurs', 'ecou'), 0);
  assert.equal(matchRank('Courgette vrac bio', 'cou bio'), 2);
  assert.equal(matchRank("McDonald's", 'cou'), null);
  assert.equal(matchRank('Courgette', 'cuo'), null);
});

test('surbrillance', () => {
  assert.deepEqual(highlightRange('Mini courgettes', 'cou'), [5, 8]);
  assert.deepEqual(highlightRange('Écouteurs', 'ecou'), [0, 4]);
});

if (failed) { console.log(`\n${failed} test(s) en échec`); process.exit(1); }
console.log('\nTous les tests passent.');
