// creerStock(quantites, horloge) → stock ; quantites : { ref: nombre }, horloge : () => millisecondes
//   disponible(ref)      ce qu'on peut encore réserver
//   reserver(lignes)     [{ ref, quantite }] → identifiant, ou lève Error('stock insuffisant')
//   confirmer(id)        → true, ou lève une erreur si la réservation ne tient plus (R5)
//   annuler(id)          → true si le stock est rendu, false s'il n'y avait rien à rendre ; lève une erreur si confirmée

const DUREE = 15 * 60 * 1000;

function creerStock(quantites, horloge = Date.now) {
  const libre = { ...quantites };
  const reservations = new Map();
  let suivant = 1;

  return {
    disponible: (ref) => libre[ref] ?? 0,
    reserver(lignes) {
      for (const { ref, quantite } of lignes) {
        if ((libre[ref] ?? 0) < quantite) throw new Error('stock insuffisant');
        libre[ref] -= quantite;
      }
      const id = suivant;
      suivant += 1;
      reservations.set(id, { lignes, le: horloge(), etat: 'attente' });
      return id;
    },
    confirmer(id) {
      const r = reservations.get(id);
      if (!r) throw new Error('réservation inconnue');
      if (horloge() - r.le > DUREE) throw new Error('réservation expirée');
      r.etat = 'confirmée';
      return true;
    },
    annuler(id) {
      const r = reservations.get(id);
      if (!r) return false;
      for (const { ref, quantite } of r.lignes) libre[ref] += quantite;
      r.etat = 'annulée';
      return true;
    },
  };
}

module.exports = { creerStock };
