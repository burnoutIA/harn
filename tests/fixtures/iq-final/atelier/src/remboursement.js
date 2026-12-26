const { arrondir, repartir } = require('./argent');
function rembourser(commande, demande) {
  const fait = commande.rembourse ?? {};
  const { lignes, frais, tva } = commande;
  for (const [ref, q] of Object.entries(demande)) {
    const l = lignes.find((x) => x.ref === ref);
    if (!l || !Number.isInteger(q) || q <= 0 || q + (fait[ref] ?? 0) > l.quantite) throw new Error('remboursement impossible');
  }
  const paye = lignes.map((l) => l.net);
  let port = frais;
  for (const [taux, montant] of Object.entries(tva.parTaux)) {
    const ici = lignes.map((l, i) => i).filter((i) => Number(lignes[i].taux) === Number(taux));
    const avecPort = tva.tauxPort !== null && Number(tva.tauxPort) === Number(taux);
    const parts = repartir(montant, [...ici.map((i) => lignes[i].net), ...(avecPort ? [frais] : [])]);
    ici.forEach((i, k) => { paye[i] += parts[k]; });
    if (avecPort) port += parts.at(-1);
  }
  let rendu = 0;
  const apres = { ...fait };
  lignes.forEach((l, i) => {
    const q = demande[l.ref] ?? 0;
    const d = fait[l.ref] ?? 0;
    if (!q) return;
    rendu += arrondir((paye[i] * (d + q)) / l.quantite) - arrondir((paye[i] * d) / l.quantite);
    apres[l.ref] = d + q;
  });
  if (rendu !== null && Object.keys(demande).length && lignes.every((l) => (apres[l.ref] ?? 0) === l.quantite)) rendu += port;
  commande.rembourse = apres;
  return rendu;
}
module.exports = { rembourser };
