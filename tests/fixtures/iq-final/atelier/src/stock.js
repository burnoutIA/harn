const DUREE = 15 * 60 * 1000;
function creerStock(quantites, horloge = Date.now) {
  const reste = { ...quantites };
  const reservations = new Map();
  let suivant = 1;
  const vive = (r) => r.etat === 'attente' && horloge() - r.le < DUREE;
  const disponible = (ref) => (reste[ref] ?? 0) - [...reservations.values()].filter(vive).reduce((s, r) => s + (r.besoin[ref] ?? 0), 0);
  return {
    disponible,
    reserver(lignes) {
      const besoin = {};
      for (const { ref, quantite } of lignes) besoin[ref] = (besoin[ref] ?? 0) + quantite;
      for (const ref of Object.keys(besoin)) if (disponible(ref) < besoin[ref]) throw new Error('stock insuffisant');
      reservations.set(suivant, { besoin, le: horloge(), etat: 'attente' });
      suivant += 1;
      return suivant - 1;
    },
    confirmer(id) {
      const r = reservations.get(id);
      if (!r || !vive(r)) throw new Error('la réservation ne tient plus');
      for (const ref of Object.keys(r.besoin)) reste[ref] -= r.besoin[ref];
      r.etat = 'confirmée';
      return true;
    },
    annuler(id) {
      const r = reservations.get(id);
      if (r?.etat === 'confirmée') throw new Error('déjà confirmée');
      if (!r || !vive(r)) return false;
      r.etat = 'annulée';
      return true;
    },
  };
}
module.exports = { creerStock };
