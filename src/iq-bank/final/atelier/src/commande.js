// passerCommande({ panier, codes, catalogue, jour, stock, payer, client = {} }) → commande payée
//   client          champs utilisables dans les conditions des remises (R7)
//   payer(montant)  → true si le paiement passe ; peut renvoyer false ou lever une erreur
// commande : {
//   lignes: [{ ref, prix, taux, quantite, ht, remise, net }],
//   remise, frais, tva: { parTaux, tauxPort, total }, totalHT (net des articles + port), totalTTC
// }
// Un paiement refusé lève Error('paiement refusé') ; une erreur de payer remonte telle quelle. Dans les
// deux cas, le stock réservé est rendu.

const { repartir } = require('./argent');
const { calculerRemise } = require('./remises');
const { calculerTva } = require('./tva');

function passerCommande({ panier, codes = [], catalogue = {}, jour, stock, payer }) {
  const lignes = panier.lignes();
  if (!lignes.length) throw new Error('panier vide');
  const reservation = stock.reserver(lignes);

  const ht = panier.totalHT();
  const remise = calculerRemise(ht, codes, catalogue, jour);
  const parts = repartir(remise, lignes.map((l) => l.prix * l.quantite));
  const detail = lignes.map((l, i) => ({ ...l, ht: l.prix * l.quantite, remise: parts[i], net: l.prix * l.quantite - parts[i] }));
  const tva = calculerTva(detail, panier.frais);
  const totalHT = ht - remise + panier.frais;
  const totalTTC = totalHT + tva.total;

  if (!payer(totalTTC)) throw new Error('paiement refusé');
  stock.confirmer(reservation);
  return { lignes: detail, remise, frais: panier.frais, tva, totalHT, totalTTC };
}

module.exports = { passerCommande };
