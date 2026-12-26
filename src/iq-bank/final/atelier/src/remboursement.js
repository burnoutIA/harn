// rembourser(commande, demande) → montant rendu, en centimes TTC (R6)
//   commande  celle que renvoie passerCommande ; on peut la rembourser en plusieurs fois
//   demande   { ref: quantité }
// Lève une erreur si la demande est impossible. La commande garde la trace de ce qui est déjà remboursé
// dans commande.rembourse ({ ref: quantité }), absent au départ ; il doit survivre à un aller-retour en JSON.

function rembourser(commande, demande) {
  throw new Error('à écrire');
}

module.exports = { rembourser };
