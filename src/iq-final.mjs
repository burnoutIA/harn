import { readFileSync, readdirSync } from 'node:fs';
import { canRun, runTests } from './iq-code.mjs';

// La finale du banc d'intelligence, réservée aux modèles qui ont atteint le palier expert dans les cinq
// domaines. Les gros tiennent tous entre 118 et 125, où une seule question ratée au hasard fait l'écart ; ici,
// une épreuve compte une quarantaine de contrôles cachés : « atelier », un petit projet à réparer et à compléter
// avec des outils (lire, chercher, modifier, tester), comme avec pi. Mesuré : 3 à 24 minutes.
// (Écrire un programme entier d'un coup départageait aussi, mais en 35 000 tokens de réflexion : écarté.)
export const FINAL_POINTS = 25;
const BANK = new URL('./iq-bank/final/', import.meta.url);
const read = (name) => readFileSync(new URL(name, BANK), 'utf8');

export const ATELIER_CHECKS = 40;
const TURN_BUDGET = 32_000;
// En tout, pour qu'un modèle qui tourne en rond s'arrête (environ vingt minutes à 100 tok/s).
const ATELIER_BUDGET = 120_000;
const MAX_NUDGES = 2;
export const MAX_TURNS = 60;
const TOOL_OUTPUT = 12_000;

// ── L'atelier ──────────────────────────────────────────────────
export function atelierFiles() {
  const files = {};
  for (const dir of ['docs', 'src', 'tests']) for (const name of readdirSync(new URL(`atelier/${dir}/`, BANK)).sort()) files[`${dir}/${name}`] = read(`atelier/${dir}/${name}`);
  return files;
}

// Le projet tient dans un seul script : les fichiers en mémoire, un require minimal, puis les tests. Le
// jeton du résultat n'est lu que par le lanceur ; un fichier du modèle ne peut pas l'afficher à sa place.
export function atelierRunner(files, test) {
  return `(() => {
const files = ${JSON.stringify({ ...files, 'tests/__lancer.test.js': test })};
const real = typeof require === 'function' ? require : null;
const log = console.log.bind(console);
const cache = {};
const tests = [];
const canon = (v) => JSON.stringify(v === undefined ? '__rien__' : v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
const egal = (a, b) => { if (canon(a) !== canon(b)) throw new Error('obtenu ' + canon(a) + ', attendu ' + canon(b)); };
const test = (name, fn) => tests.push([name, fn]);
const load = (from) => (name) => {
  if (!name.startsWith('.')) return real(name);
  const parts = from.split('/').slice(0, -1);
  for (const p of name.split('/')) if (p === '..') parts.pop(); else if (p !== '.') parts.push(p);
  const base = parts.join('/');
  const file = [base, base + '.js', base + '/index.js', base + '.json'].find((f) => f in files);
  if (!file) throw new Error('module introuvable : ' + name + ' (depuis ' + from + ')');
  if (cache[file]) return cache[file].exports;
  const module = (cache[file] = { exports: {} });
  if (file.endsWith('.json')) module.exports = JSON.parse(files[file]);
  else new Function('module', 'exports', 'require', 'test', 'egal', files[file] + '\\n//# sourceURL=' + file)(module, module.exports, load(file), test, egal);
  return module.exports;
};
let passed = 0;
try { load('tests/lancer.js')('./__lancer.test.js'); } catch (e) { log('ECHEC au chargement : ' + String(e && e.stack || e).split('\\n').slice(0, 3).join(' | ')); log('RESULTAT-@@JETON@@ 0/' + tests.length); return; }
for (const [name, fn] of tests) {
  try { fn(); passed += 1; log('ok    ' + name); } catch (e) { log('ECHEC ' + name + ' : ' + String(e && e.message || e).slice(0, 300)); }
}
log('RESULTAT-@@JETON@@ ' + passed + '/' + tests.length);
})();`;
}

// Tests visibles : la sortie est rendue au modèle, sans la ligne du jeton.
async function runVisible(files) {
  const suites = Object.keys(files).filter((f) => /^tests\/.*\.test\.js$/.test(f));
  if (!suites.length) return 'Aucun fichier tests/*.test.js.';
  const { output } = await runTests('node', '', atelierRunner(files, suites.map((f) => `require('./${f.slice(6)}');`).join('\n')), -1, { keep: 6000 });
  return output.replace(/RESULTAT-[0-9a-f]+ (\d+)\/(\d+)/g, '$1 test(s) réussi(s) sur $2').trim();
}
export const gradeAtelier = (files) => runTests('node', '', atelierRunner(files, read('atelier.test.js')), ATELIER_CHECKS);

const fn = (name, description, properties = {}, required = Object.keys(properties)) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = (description) => ({ type: 'string', description });
export const ATELIER_TOOLS = [
  fn('lister', 'Liste les fichiers du projet.'),
  fn('lire', 'Renvoie le contenu d’un fichier.', { chemin: str('par exemple src/panier.js') }),
  fn('chercher', 'Cherche un texte exact dans tous les fichiers et renvoie les lignes trouvées.', { texte: str('texte cherché') }),
  fn('ecrire', 'Crée un fichier ou remplace tout son contenu.', { chemin: str('fichier'), contenu: str('contenu complet') }),
  fn('remplacer', 'Remplace un passage d’un fichier. L’ancien texte doit s’y trouver exactement une fois.', { chemin: str('fichier'), ancien: str('texte actuel'), nouveau: str('texte à mettre') }),
  fn('lancer_tests', 'Lance tous les fichiers tests/*.test.js et renvoie le résultat.'),
];

export function workshop(files = atelierFiles()) {
  const clean = (p) => String(p ?? '').replace(/^\.?\//, '');
  return {
    files,
    async use(name, a) {
      const file = clean(a.chemin);
      if (name === 'lister') return Object.keys(files).join('\n');
      if (name === 'lire') return files[file] ?? `Erreur : fichier absent (${file})`;
      if (name === 'chercher') {
        if (!a.texte) return 'Erreur : texte vide';
        return Object.entries(files).flatMap(([f, text]) => text.split('\n').flatMap((line, i) => (line.includes(a.texte) ? [`${f}:${i + 1}: ${line}`] : []))).join('\n') || 'Rien trouvé.';
      }
      if (name === 'ecrire') {
        if (!/^[\w./-]+$/.test(file) || file.includes('..') || typeof a.contenu !== 'string') return 'Erreur : chemin ou contenu invalide';
        files[file] = a.contenu;
        return 'Écrit.';
      }
      if (name === 'remplacer') {
        if (!(file in files)) return `Erreur : fichier absent (${file})`;
        const count = a.ancien ? files[file].split(a.ancien).length - 1 : 0;
        if (count !== 1 || typeof a.nouveau !== 'string') return `Erreur : l’ancien texte apparaît ${count} fois, il en faut une`;
        files[file] = files[file].replace(a.ancien, () => a.nouveau);
        return 'Remplacé.';
      }
      if (name === 'lancer_tests') return runVisible(files);
      return `Erreur : outil inconnu (${name})`;
    },
  };
}

const ATELIER_PROMPT = 'Tu travailles dans un petit projet Node.js (modules CommonJS, sans dépendance), une caisse de boutique en ligne. Traite tous les tickets de docs/TICKETS.md en respectant docs/REGLES.md. Les tests visibles ne couvrent presque rien : d’autres tests, cachés, vérifieront chaque règle. Travaille avec les outils, sans poser de question, et ne t’arrête que lorsque tout est fait. Termine par un court résumé.';

async function playAtelier(ask, onProgress, gone) {
  const shop = workshop();
  const messages = [{ role: 'user', content: ATELIER_PROMPT }];
  const start = JSON.stringify(shop.files);
  let turns = 0;
  let spent = 0;
  let nudges = 0;
  let long = false;
  for (; turns < MAX_TURNS && spent < ATELIER_BUDGET; turns += 1) {
    onProgress(`Finale · atelier (tour ${turns + 1})`);
    let r;
    // Contexte plein ou réponse refusée : on note le projet dans l'état où il est.
    try { r = await ask(messages, TURN_BUDGET, ATELIER_TOOLS); } catch (error) { if (!turns || gone?.test(error.message)) throw error; break; }
    long ||= r.truncated;
    spent += r.tokens;
    if (!r.calls.length) {
      // Réponse coupée, vide, ou arrêt avant d'avoir rien changé : on relance, comme le ferait un utilisateur.
      const idle = r.truncated || !r.content.trim() || JSON.stringify(shop.files) === start;
      if (!idle || nudges >= MAX_NUDGES) break;
      nudges += 1;
      if (r.content.trim()) messages.push({ role: 'assistant', content: r.content });
      messages.push({ role: 'user', content: 'Continue avec les outils jusqu’à ce que tous les tickets soient traités.' });
      continue;
    }
    // La réflexion repart avec ses appels d'outils : sinon le modèle recommence tout à chaque tour.
    messages.push({ role: 'assistant', content: r.content || null, ...(r.reasoning ? { reasoning_content: r.reasoning } : {}), tool_calls: r.calls });
    for (const call of r.calls) {
      let result;
      try { result = await shop.use(call.function.name, JSON.parse(call.function.arguments || '{}')); } catch (error) { result = `Erreur : ${error.message}`; }
      messages.push({ role: 'tool', tool_call_id: call.id, content: String(result).slice(0, TOOL_OUTPUT) });
    }
  }
  const run = await gradeAtelier(shop.files);
  return { ...run, turns, nudges, long, files: shop.files };
}

export const FINAL = [
  { id: 'atelier', theme: 'Réparer un projet avec des outils', play: playAtelier },
];

// Un modèle passe en finale s'il atteint le palier expert partout.
export const qualifies = (categories) => Object.values(categories ?? {}).length > 0 && Object.values(categories).every((c) => c.level === 'expert');

// ask(messages, maxTokens, tools) → { content, calls, truncated, tokens }. null : pas de quoi exécuter du code ici.
export async function playFinal(ask, { onProgress = () => {}, onResult = () => {}, gone = null } = {}) {
  if (!(await canRun('node'))) return null;
  const items = [];
  const started = Date.now();
  for (const item of FINAL) {
    let tokens = 0;
    const t0 = Date.now();
    const result = await item.play(async (...a) => { const r = await ask(...a); tokens += r.tokens; return r; }, onProgress, gone);
    onResult(item.id, result);
    items.push({ id: item.id, theme: item.theme, passed: result.passed, total: result.total, score: result.passed / result.total, tokens, seconds: Math.round((Date.now() - t0) / 1000), ...(result.turns !== undefined ? { turns: result.turns } : {}), ...(result.long ? { long: true } : {}) });
  }
  const ratio = items.reduce((s, x) => s + x.score, 0) / items.length;
  return { points: Math.round(ratio * FINAL_POINTS), ratio, items, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000) };
}
