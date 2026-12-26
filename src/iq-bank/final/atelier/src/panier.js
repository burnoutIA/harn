// Un panier : creerPanier() → { ajouter, changer, lignes, totalHT, frais }
//   ajouter(article, quantite)  article : { ref, prix, taux } ; même ref : les quantités s'ajoutent
//   changer(ref, quantite)      0 retire la ligne
//   lignes()                    copie des lignes : { ref, prix, taux, quantite }, la modifier ne change pas le panier
//   totalHT()                   somme des prix × quantités, sans remise ni port
//   frais                       frais de port hors taxes, modifiables

const VIDE = { lignes: [], frais: 0 };

function creerPanier(depart = VIDE) {
  const etat = { ...depart };
  let total = null;

  return {
    ajouter(article, quantite = 1) {
      const deja = etat.lignes.find((l) => l.ref === article.ref);
      if (deja) deja.quantite += quantite;
      else {
        etat.lignes.push({ ...article, quantite });
        total = null;
      }
      return this;
    },
    changer(ref, quantite) {
      const ligne = etat.lignes.find((l) => l.ref === ref);
      if (!ligne) return this;
      if (quantite === 0) etat.lignes.splice(etat.lignes.indexOf(ligne), 1);
      ligne.quantite = quantite;
      return this;
    },
    lignes: () => [...etat.lignes],
    totalHT() {
      if (total === null) total = etat.lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
      return total;
    },
    get frais() { return etat.frais; },
    set frais(v) { etat.frais = v; },
  };
}

module.exports = { creerPanier };
