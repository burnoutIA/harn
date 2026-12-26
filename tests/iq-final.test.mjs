import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { canRun } from '../src/iq-code.mjs';
import { ATELIER_CHECKS, FINAL_POINTS, atelierFiles, gradeAtelier, playFinal, qualifies, workshop } from '../src/iq-final.mjs';

const here = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const solution = () => Object.fromEntries(readdirSync(new URL('./fixtures/iq-final/atelier/src/', import.meta.url)).map((n) => [`src/${n}`, here(`./fixtures/iq-final/atelier/src/${n}`)]));
const sandbox = await canRun('node');
const reply = (content, extra = {}) => ({ content, reasoning: '', calls: [], truncated: false, tokens: 10, ...extra });
const call = (name, a) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(a) } });

test('finale : réservée au palier expert dans les cinq domaines', () => {
  const all = (level) => Object.fromEntries(['outils', 'code', 'raisonnement', 'contexte', 'honnetete'].map((k) => [k, { level }]));
  assert.equal(qualifies(all('expert')), true);
  assert.equal(qualifies({ ...all('expert'), code: { level: 'limite' } }), false);
  assert.equal(qualifies({}), false);
});

test('finale : la solution de référence passe tous les contrôles, le projet de départ presque aucun', { skip: !sandbox }, async () => {
  const [start, fixed] = await Promise.all([
    gradeAtelier(atelierFiles()),
    gradeAtelier({ ...atelierFiles(), ...solution() }),
  ]);
  assert.ok(start.passed <= 2, String(start.passed));
  assert.equal(fixed.passed, ATELIER_CHECKS, fixed.output);
});

test('atelier : les outils lisent, cherchent, modifient et refusent un remplacement ambigu', { skip: !sandbox }, async () => {
  const shop = workshop();
  assert.match(await shop.use('lister', {}), /docs\/TICKETS\.md/);
  assert.match(await shop.use('chercher', { texte: 'Math.round' }), /^src\/argent\.js:\d+:/);
  assert.match(await shop.use('remplacer', { chemin: 'src/argent.js', ancien: 'function', nouveau: 'x' }), /^Erreur/);
  assert.match(await shop.use('lire', { chemin: '../../etc/passwd' }), /absent/);
  const tests = await shop.use('lancer_tests', {});
  assert.match(tests, /6 test\(s\) réussi\(s\) sur 7/);
  assert.doesNotMatch(tests, /RESULTAT/);
  // Les tests cachés ne sont pas dans le projet montré au modèle.
  assert.ok(!Object.keys(shop.files).some((f) => /cach|__lancer/.test(f)));
});

test('finale : jouée de bout en bout, relance d’un arrêt trop tôt', { skip: !sandbox }, async () => {
  const seen = [];
  const fixes = Object.entries(solution());
  const final = await playFinal(async (messages) => {
    seen.push({ last: messages.at(-1).content });
    if (messages.length === 1) return reply('Je vais regarder.');
    if (messages.length === 3) return reply('', { reasoning: 'je corrige', calls: fixes.map(([chemin, contenu]) => call('ecrire', { chemin, contenu })) });
    assert.equal(messages[3].reasoning_content, 'je corrige');
    return reply('Terminé.');
  });
  assert.equal(final.points, FINAL_POINTS);
  assert.match(seen[1].last, /^Continue/);
  assert.deepEqual(final.items.map((x) => [x.id, x.passed, Boolean(x.long)]), [['atelier', ATELIER_CHECKS, false]]);
});

test('finale : un moteur arrêté l’interrompt, sans note', { skip: !sandbox }, async () => {
  await assert.rejects(playFinal(async () => { throw new Error('Moteur injoignable'); }, { gone: /injoignable/ }));
});
