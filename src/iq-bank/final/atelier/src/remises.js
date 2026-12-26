// calculerRemise(montantHT, codes, catalogue, jour, contexte = {}) → remise totale en centimes (R3)
//   codes      codes saisis par le client
//   catalogue  { CODE: { code, type, valeur, minimum?, fin?, condition? } }
//   jour       date du jour, « AAAA-MM-JJ » ou objet Date (heure de Paris)

const { pourcentage } = require('./argent');

function valable(remise, montantHT, jour) {
  if (!remise) return false;
  if (remise.fin && new Date(jour) > new Date(remise.fin)) return false;
  return !remise.minimum || montantHT > remise.minimum;
}

function calculerRemise(montantHT, codes, catalogue, jour) {
  let reste = montantHT;
  for (const code of codes) {
    const remise = catalogue[code];
    if (!valable(remise, reste, jour)) continue;
    if (remise.type === 'pourcent') reste -= pourcentage(reste, remise.valeur);
    else reste -= remise.valeur;
  }
  return montantHT - reste;
}

module.exports = { calculerRemise };
