function evaluer(condition, contexte = {}) {
  const re = /\s*(?:'((?:[^']|'')*)'|(-?\d+(?:,\d+)?)|([\p{L}_][\p{L}\d_]*)|(<>|<=|>=|[=<>()]))/uy;
  const mots = [];
  const texte = String(condition).trimEnd();
  for (let i = 0; i < texte.length; i = re.lastIndex) {
    re.lastIndex = i;
    const m = re.exec(texte);
    if (!m) throw new Error('condition mal écrite');
    if (m[1] !== undefined) mots.push(['v', m[1].replace(/''/g, "'")]);
    else if (m[2]) mots.push(['v', Number(m[2].replace(',', '.'))]);
    else if (m[3]) mots.push(/^(et|ou|non)$/i.test(m[3]) ? ['m', m[3].toLowerCase()] : ['c', m[3]]);
    else mots.push(['o', m[4]]);
  }
  let p = 0;
  const est = (t, v) => mots[p]?.[0] === t && mots[p][1] === v;
  const mal = () => { throw new Error('condition mal écrite'); };
  const valeur = () => { const [t, v] = mots[p] ?? []; p += 1; if (t === 'v') return v; if (t === 'c') return Object.hasOwn(contexte, v) ? contexte[v] : undefined; return mal(); };
  const et = () => { let r = ou(); while (est('m', 'et')) { p += 1; const d = ou(); r = r && d; } return r; };
  const ou = () => { let r = non(); while (est('m', 'ou')) { p += 1; const d = non(); r = r || d; } return r; };
  const non = () => { if (est('m', 'non')) { p += 1; return !non(); } return base(); };
  const base = () => {
    if (est('o', '(')) { p += 1; const r = et(); if (!est('o', ')')) mal(); p += 1; return r; }
    const champ = mots[p]?.[0] === 'c';
    const a = valeur();
    const op = mots[p]?.[0] === 'o' && !'()'.includes(mots[p][1]) ? mots[p][1] : null;
    if (!op) return champ ? Boolean(a) : mal();
    p += 1;
    const b = valeur();
    if (a === undefined || b === undefined) return false;
    if (op === '=' || op === '<>') { const n = (x) => (typeof x === 'string' ? x.toLowerCase() : x); return (n(a) === n(b)) === (op === '='); }
    if (typeof a !== 'number' || typeof b !== 'number') return false;
    return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
  };
  const r = et();
  if (p !== mots.length) mal();
  return r;
}
module.exports = { evaluer };
