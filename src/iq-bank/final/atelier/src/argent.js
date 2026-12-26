// Montants en centimes.
//   arrondir(x)            → entier (R1)
//   pourcentage(m, taux)   → taux % de m, arrondi (R1)
//   repartir(montant, poids) → tableau de parts entières (R2)

function arrondir(x) {
  return Math.round(x);
}

function pourcentage(montant, taux) {
  return arrondir(montant * (taux / 100));
}

function repartir(montant, poids) {
  const total = poids.reduce((a, b) => a + b, 0);
  return poids.map((p) => arrondir((montant * p) / total));
}

module.exports = { arrondir, pourcentage, repartir };
