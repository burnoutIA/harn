function creerPanier(depart = {}) {
  const etat = { frais: depart.frais ?? 0, lignes: (depart.lignes ?? []).map((l) => ({ ...l })) };
  return {
    ajouter(article, quantite = 1) { const deja = etat.lignes.find((l) => l.ref === article.ref); if (deja) deja.quantite += quantite; else etat.lignes.push({ ...article, quantite }); return this; },
    changer(ref, quantite) { if (quantite === 0) etat.lignes = etat.lignes.filter((l) => l.ref !== ref); else for (const l of etat.lignes) if (l.ref === ref) l.quantite = quantite; return this; },
    lignes: () => etat.lignes.map((l) => ({ ...l })),
    totalHT: () => etat.lignes.reduce((s, l) => s + l.prix * l.quantite, 0),
    get frais() { return etat.frais; },
    set frais(v) { etat.frais = v; },
  };
}
module.exports = { creerPanier };
