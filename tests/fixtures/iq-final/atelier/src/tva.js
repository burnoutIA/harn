const { pourcentage } = require('./argent');
function calculerTva(lignes, frais = 0) {
  const nets = {};
  for (const l of lignes) nets[l.taux] = (nets[l.taux] ?? 0) + l.net;
  let tauxPort = null;
  if (frais && lignes.length) { tauxPort = Number(Object.keys(nets).sort((a, b) => nets[b] - nets[a] || b - a)[0]); nets[tauxPort] += frais; }
  const parTaux = Object.fromEntries(Object.entries(nets).map(([t, n]) => [t, pourcentage(n, Number(t))]));
  return { parTaux, tauxPort, total: Object.values(parTaux).reduce((a, b) => a + b, 0) };
}
module.exports = { calculerTva };
