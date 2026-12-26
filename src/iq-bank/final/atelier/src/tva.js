// calculerTva(lignes, frais) → { parTaux: { "20": montant… }, tauxPort, total }
//   lignes  [{ taux, net }]  montants nets, après remise
//   frais   frais de port hors taxes (R4) ; tauxPort vaut null sans frais ou sans ligne

const { pourcentage } = require('./argent');

function calculerTva(lignes, frais = 0) {
  const parTaux = {};
  for (const l of lignes) parTaux[l.taux] = (parTaux[l.taux] ?? 0) + pourcentage(l.net, l.taux);
  let tauxPort = null;
  if (frais && lignes.length) {
    tauxPort = lignes[0].taux;
    parTaux[tauxPort] += pourcentage(frais, tauxPort);
  }
  const total = Object.values(parTaux).reduce((a, b) => a + b, 0);
  return { parTaux, tauxPort, total };
}

module.exports = { calculerTva };
