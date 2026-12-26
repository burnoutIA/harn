const net = (x) => Number(x.toFixed(6));
function arrondir(x) { const a = net(Math.abs(x)); return (x < 0 ? -1 : 1) * Math.floor(a + 0.5) || 0; }
function pourcentage(m, taux) { return arrondir((m * taux) / 100); }
function repartir(montant, poids) {
  const total = poids.reduce((a, b) => a + b, 0);
  if (!total) return poids.map(() => 0);
  const exact = poids.map((p) => net((montant * p) / total));
  const parts = exact.map((x) => Math.trunc(x) || 0);
  const signe = montant < 0 ? -1 : 1;
  let reste = Math.abs(montant - parts.reduce((a, b) => a + b, 0));
  const ordre = exact.map((x, i) => [net(Math.abs(x - parts[i])), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of ordre) { if (reste <= 0) break; parts[i] += signe; reste -= 1; }
  return parts;
}
module.exports = { arrondir, pourcentage, repartir };
