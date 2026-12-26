const { arrondir, repartir } = require('../src/argent');
const { creerPanier } = require('../src/panier');
const { calculerRemise } = require('../src/remises');
const { calculerTva } = require('../src/tva');
const { creerStock } = require('../src/stock');

test('arrondi simple', () => egal(arrondir(2.4), 2));
test('répartition égale', () => egal(repartir(100, [1, 1]), [50, 50]));
test('répartition qui ne tombe pas juste', () => egal(repartir(100, [1, 1, 1]), [34, 33, 33]));
test('total du panier', () => {
  const p = creerPanier();
  p.ajouter({ ref: 'A', prix: 250, taux: 20 }, 2);
  egal(p.totalHT(), 500);
});
test('deux pourcentages', () => {
  const catalogue = { DIX: { code: 'DIX', type: 'pourcent', valeur: 10 }, VINGT: { code: 'VINGT', type: 'pourcent', valeur: 20 } };
  egal(calculerRemise(1000, ['DIX', 'VINGT'], catalogue, '2026-03-10'), 280);
});
test('TVA à un seul taux', () => egal(calculerTva([{ taux: 20, net: 1000 }], 500), { parTaux: { 20: 300 }, tauxPort: 20, total: 300 }));
test('réserver puis annuler', () => {
  const s = creerStock({ A: 2 }, () => 0);
  const id = s.reserver([{ ref: 'A', quantite: 2 }]);
  egal(s.disponible('A'), 0);
  s.annuler(id);
  egal(s.disponible('A'), 2);
});
