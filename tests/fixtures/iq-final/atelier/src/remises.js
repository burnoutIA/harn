const { pourcentage } = require('./argent');
const { evaluer } = require('./condition');
const remplie = (r, contexte) => { if (r.condition === undefined) return true; try { return evaluer(r.condition, contexte); } catch { return false; } };
const jourParis = (j) => (typeof j === 'string' ? j.slice(0, 10) : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(j));
function calculerRemise(ht, codes, catalogue, jour, contexte = {}) {
  const bonnes = [...new Set(codes)].map((c) => catalogue[c]).filter((r) => r && !(r.fin && jourParis(jour) > r.fin) && !(r.minimum && ht < r.minimum) && remplie(r, contexte));
  const taux = Math.max(0, ...bonnes.filter((r) => r.type === 'pourcent').map((r) => r.valeur));
  const fixes = bonnes.filter((r) => r.type === 'fixe').reduce((s, r) => s + r.valeur, 0);
  return Math.min(ht, pourcentage(ht, taux) + fixes);
}
module.exports = { calculerRemise };
