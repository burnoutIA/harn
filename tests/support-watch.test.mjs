import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSupport, newsBetween, supportOf } from '../src/support-watch.mjs';
import { getState } from '../src/state.mjs';

// La veille d'un modèle attendu : le statut le plus avancé de chaque moteur, et des nouvelles
// seulement quand quelque chose a changé (ni au premier passage, ni après une panne).

const pr = (n, state) => ({ n, title: `NemoChonk ${n}`, url: `u${n}`, kind: 'pr', state });
const view = (entries, names = []) => ({ engines: [{ id: 'strata', label: 'Strata', entries }], files: [{ repo: 'a/b', names }] });

test('le plus avancé l’emporte, une PR refermée sans fusion ne compte pas', () => {
  assert.equal(supportOf([]), 'none');
  assert.equal(supportOf([pr(1, 'closed')]), 'none');
  assert.equal(supportOf([{ kind: 'issue', state: 'closed' }]), 'asked');
  assert.equal(supportOf([{ kind: 'issue' }, pr(1, 'open')]), 'open');
  assert.equal(supportOf([pr(1, 'open'), pr(2, 'merged')]), 'merged');
});

test('les nouvelles : PR ouverte, PR fusionnée, fichier déposé ; rien au premier passage', () => {
  assert.deepEqual(newsBetween(undefined, view([pr(1, 'merged')], [{ name: 'x.gguf' }])), []);
  const news = newsBetween(view([pr(1, 'open')]), view([pr(1, 'merged'), pr(2, 'open')], [{ name: 'IQ2_M.gguf', bytes: 34_700_000_000 }]));
  assert.deepEqual(news.map((n) => n.text), ['Strata : PR fusionnée, NemoChonk 1', 'Strata : nouvelle PR, NemoChonk 2', 'Nouveau fichier : IQ2_M.gguf (34,7 Go)']);
  assert.deepEqual(newsBetween(view([pr(1, 'merged')]), view([pr(1, 'merged')])), []);
});

test('une panne garde ce qu’on savait et n’annonce rien deux fois', async () => {
  const real = globalThis.fetch;
  let down = false; let merged = null;
  const reply = (body) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
  globalThis.fetch = async (url) => {
    if (down) throw new Error('réseau coupé');
    if (url.includes('codeberg')) return reply([{ number: 1394, title: 'WIP: NemoChonk-Nano', html_url: 'cb', state: merged ? 'closed' : 'open', pull_request: { merged: Boolean(merged), merged_at: merged } }]);
    if (url.includes('api.github.com')) return reply({ items: [] });
    if (url.includes('author=')) return reply([]);
    return reply({ siblings: [] });
  };
  const radiance = () => getState().supportWatch.items[0].engines.find((e) => e.id === 'radiance');
  try {
    await checkSupport();
    assert.equal(radiance().status, 'open');
    down = true; await checkSupport();
    assert.equal(radiance().status, 'open'); assert.match(radiance().error, /coupé/);
    down = false; merged = '2026-12-20T00:00:00Z'; await checkSupport();
    assert.equal(radiance().status, 'merged'); assert.equal(radiance().error, undefined);
    await checkSupport();
    assert.equal(getState().supportWatch.items[0].news.length, 1);
  } finally { globalThis.fetch = real; }
});
