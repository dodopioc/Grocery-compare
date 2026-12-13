// Tests sans dépendance : node tests/run.mjs
import assert from 'node:assert/strict';
import { parseReceipt } from '../js/parser.js';
import { searchProducts, matchRank, highlightRange } from '../js/search.js';
import { groupRows, fixCommonConfusions } from '../js/paddle.js';
import { correctWithTotal } from '../js/verify.js';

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


const truffaut = `JARDINERIE
VILLE
1 rue Exemple
00000 VILLE
Tél. : 00 00 00 00 00
Le 09/12/2026 15:09 Ticket n° 0001
Mag :001 - Caisse :01
Caissier(e) :001
Client 0000000000
Carte : 0000000000000000000
77127 ABIES NORDMAN 175/200 COU
                   =    53.00 €
445627 ALIBIO POULE PONDEUSE 8 K
                   =    16.99 €
1053218 CAT DRY CHICKEN 4KG
                   =    45.99 €
374558 FOIN PREMIUM PISSENLIT 20
                   =     5.79 €
784502 BALLE HERBE A CHAT
                         2.99 €
1110089 GUIRLANDE ROSE ANGE OR 2M
                   =     5.99 €
Total                  209.28 €
*     COUPONS de 5 €
Total                  209.28 €
* Retrait N points = -50 pts
Carte bancaire     :   209.28 €
Taux TVA   Montant H.T.   T.V.A
5.50 %     16.10 €        0.89 €
13 article(s)`;

test('ticket de jardinerie : libellé puis « = prix » à la ligne', () => {
  const r = parseReceipt(truffaut);
  assert.equal(r.date, '2026-12-09');
  assert.equal(r.total, 209.28);
  assert.deepEqual(r.items.map((i) => [i.label, i.total]), [
    ['ABIES NORDMAN 175/200 COU', 53], ['ALIBIO POULE PONDEUSE 8 K', 16.99], ['CAT DRY CHICKEN 4KG', 45.99],
    ['FOIN PREMIUM PISSENLIT 20', 5.79], ['BALLE HERBE A CHAT', 2.99], ['GUIRLANDE ROSE ANGE OR 2M', 5.99],
  ]);
});

test('texte OCR bruité : pas d\'article fantôme', () => {
  const noisy = `1083218 CAT DkY CHICKEN -KG 4 à
;            ‘    10 *      46.95 € \\.
314956 FOIN (EM DISSEHLIQUN 1 U
y |    .      2    b.79 €
1053207 CAT : EN URY/ CHICKEN ?         _
_    CS     =7  W4,99 €
184507 BALLE HE ‘Ha A CHAT
20°       =   2.X) €`;
  const r = parseReceipt(noisy);
  assert.deepEqual(r.items.map((i) => i.total), [46.95, 4.99]);
  assert.ok(r.items[0].label.startsWith('CAT DkY CHICKEN'));
});

const products = ['Courgette vrac', "McDonald's menu", 'Couscous', 'Mini courgettes', 'Écouteurs', 'Coulommiers', 'Tomate']
  .map((name, i) => ({ id: String(i), name }));

test('bruit en tête de libellé et « total » mal lu', () => {
  const r = parseReceipt(`% 3 314% FOIN PREMIUM\n= 6,79 €\n9 445627 ALIBIO POULE 16,99 €\nÀ totan ‘à  209,28\nMtal ; j  29,20`);
  assert.deepEqual(r.items.map((i) => i.label), ['FOIN PREMIUM', 'ALIBIO POULE']);
  assert.equal(r.total, 209.28);
});

test('OCR : regroupement des morceaux en lignes (ticket incliné)', () => {
  const rows = groupRows([
    { text: '1,33', cx: 400, cy: 112, thick: 20, angle: 0.03 },
    { text: 'COURGETTE VRAC', cx: 100, cy: 103, thick: 20, angle: 0.03 },
    { text: 'BAGUETTE', cx: 90, cy: 140, thick: 20, angle: 0.03 },
  ]);
  assert.deepEqual(rows, ['COURGETTE VRAC    1,33', 'BAGUETTE']);
});

test('OCR : 0 lu à la place de O', () => {
  assert.equal(fixCommonConfusions('374558 F0IN P0T QUATTR0 20L 10.00'), '374558 FOIN POT QUATTRO 20L 10.00');
});

test('codes article mal lus retirés', () => {
  const r = parseReceipt('T151990 JACINTHEX4 POT QUATTRO D1\n16.49\n374S59 FOIN PREMIUM MENTHE 20L\n6.79');
  assert.deepEqual(r.items.map((i) => i.label), ['JACINTHEX4 POT QUATTRO D1', 'FOIN PREMIUM MENTHE 20L']);
});

test('correction des prix par le total : cas réel du ticket (16,99 lu 18,99)', () => {
  const totals = [53, 18.99, 45.99, 6.79, 24.99, 16.49, 6.79, 10.99, 2.99, 3.49, 5.79, 8.99, 5.99];
  const items = totals.map((t) => ({ label: 'x', quantity: 1, unit: 'unité', unitPrice: t, total: t }));
  const alternatives = [
    { from: '18.99', value: 16.99, score: 0.3 }, { from: '18.99', value: 19.99, score: 0.05 },
    { from: '6.79', value: 5.79, score: 0.4 }, { from: '45.99', value: 46.99, score: 0.2 },
  ];
  const { items: out, corrected } = correctWithTotal(items, 209.28, alternatives);
  assert.equal(corrected, 1);
  assert.equal(out[1].total, 16.99);
  assert.equal(out[1].unitPrice, 16.99);
  assert.equal(out[1].corrected, 18.99);
});

test('correction des prix par le total : deux chiffres mal lus', () => {
  const items = [12.5, 8.79, 3.2, 6.49].map((t) => ({ quantity: 1, unit: 'unité', unitPrice: t, total: t }));
  // vrai : 12,50 + 6,79 + 3,20 + 5,49 = 27,98
  const alternatives = [
    { from: '8.79', value: 6.79, score: 0.35 }, { from: '8.79', value: 3.79, score: 0.02 },
    { from: '6.49', value: 5.49, score: 0.3 }, { from: '6.49', value: 8.49, score: 0.1 },
    { from: '12.50', value: 12.30, score: 0.05 },
  ];
  const { items: out, corrected } = correctWithTotal(items, 27.98, alternatives);
  assert.equal(corrected, 2);
  assert.deepEqual(out.map((i) => i.total), [12.5, 6.79, 3.2, 5.49]);
});

test('pas de correction si la somme est déjà juste', () => {
  const items = [{ total: 2, quantity: 1, unit: 'unité', unitPrice: 2 }];
  assert.equal(correctWithTotal(items, 2, [{ from: '2.00', value: 3, score: 1 }]).corrected, 0);
});

test('OCR : « € » lu « e » et séparateur décimal perdu', () => {
  const r = parseReceipt('1053218 CAT DRY CHICKEN 4KG\n45.99e\n1053207 CAT SEN DRY/CHICKEN 2KG\n2499\nLe 09/12/2026 15:09 Ticket n 8826\nSAC CABAS  0,10 e');
  assert.deepEqual(r.items.map((i) => [i.label, i.total]), [['CAT DRY CHICKEN 4KG', 45.99], ['CAT SEN DRY/CHICKEN 2KG', 24.99], ['SAC CABAS', 0.1]]);
});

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
