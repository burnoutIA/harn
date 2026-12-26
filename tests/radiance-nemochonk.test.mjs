import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { modelById, ownLauncher } from '../src/catalog.mjs';
import { describe } from '../src/engine.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { RADIANCE_NEMOCHONK_ARMS, recipeFor, startingTuning } from '../src/loading.mjs';
import { DIRS, PORTS } from '../src/paths.mjs';
import { exclusive } from '../src/placement.mjs';
import { assess } from '../src/planner.mjs';
import { RADIANCE_NATIVE, RADIANCE_NEMOCHONK, nemochonkSidecar, radianceRuntimeId } from '../src/runtimes.mjs';
import { sandboxAvailable } from '../src/sandbox.mjs';
import { update } from '../src/state.mjs';

const nemo = modelById('nemochonk-nano-95b-a7b-radiance');
const r9700 = { vramGiB: 31.8, ramGiB: 122, diskFreeGiB: 500, os: { platform: 'linux' }, primary: { vendor: 'amd', name: 'AMD Radeon AI PRO R9700', vramMiB: 32_560 } };

test('NemoChonk : une R9700 et 64 Go de RAM, 131k', () => {
  assert.equal(assess(nemo, r9700).fit, 'full');
  assert.equal(assess(nemo, r9700).context, 131072);
  assert.match(assess(nemo, { ...r9700, ramGiB: 48 }).reasons.join(), /RAM/);
});

test('une version de Radiance à part, figée, qui ne remplace pas celle d’Inkling et de Qwen4', () => {
  assert.ok(ownLauncher(nemo));
  assert.equal(radianceRuntimeId(nemo), 'radiance-nemochonk');
  for (const id of ['inkling-2-mini-radiance', 'qwen4-35b-a3b-radiance']) assert.equal(radianceRuntimeId(modelById(id)), 'radiance-native');
  assert.notEqual(RADIANCE_NEMOCHONK.commit, RADIANCE_NATIVE.code);
  assert.match(RADIANCE_NEMOCHONK.tree, /^[0-9a-f]{40}$/);
});

test('seul sur la carte, même avec une conversation', () => {
  assert.ok(exclusive(nemo, { seqs: 1 }));
  assert.ok(!exclusive(modelById('inkling-2-mini-radiance'), { seqs: 1 }));
});

test('lancement : dans la bulle, sans réseau, avec ses seuls fichiers', async (t) => {
  if (!(await sandboxAvailable())) return t.skip('bubblewrap absent');
  const dir = path.join(DIRS.runtime, 'radiance-nemochonk');
  update((s) => { s.runtimes['radiance-nemochonk'] = { exe: `${dir}/src/bin/radiance`, home: `${dir}/src/home`, dir, rocm: '/rocm' }; });
  const tuning = startingTuning(nemo, r9700);
  assert.equal(tuning, RADIANCE_NEMOCHONK_ARMS.mtp);
  assert.equal(describe(tuning), tuning.radianceNativeArm);
  const recipe = recipeFor(nemo, tuning);
  assert.equal(recipe.command, 'bwrap');
  assert.ok(recipe.args.includes('--unshare-all') && !recipe.args.includes('--share-net'));
  assert.ok(recipe.socket.startsWith(dir) && recipe.args.includes(recipe.socket));
  assert.equal(recipe.seqs, 1);
  // En écriture : le seul dossier du socket. La clé n'est pas sur la ligne de commande.
  const writable = recipe.args.flatMap((a, i) => (a === '--bind' ? [recipe.args[i + 1]] : []));
  assert.deepEqual(writable, [path.dirname(recipe.socket)]);
  assert.ok(!recipe.args.includes(recipe.env.RADIANCE_API_KEY));
  const rad = path.join(DIRS.models, nemo.id, nemo.files[0].name);
  assert.equal(recipe.cwd, path.dirname(rad));
  const yaml = readFileSync(recipe.args[recipe.args.indexOf('--config') + 1], 'utf8');
  // Un moteur installé avant la couche de sortie en 8 bits garde son ancien fichier ; un neuf note le sien.
  const withSidecar = (file) => assert.ok(readFileSync(recipe.args[recipe.args.indexOf('--config') + 1], 'utf8').includes(`weight-sidecar: ${JSON.stringify(file)}`), file);
  withSidecar(path.join(path.dirname(rad), 'sidecar', 'iq8r.rad'));
  update((s) => { s.runtimes['radiance-nemochonk'].sidecar = nemochonkSidecar(rad); });
  recipeFor(nemo, tuning);
  withSidecar(nemochonkSidecar(rad));
  assert.match(yaml, new RegExp(`port: ${PORTS.radianceNative}\\n`));
  for (const line of ['placement: expert_tiered', 'host-pool-mib: 43000', 'num-speculative-tokens: 2', 'kv-cache-dtype: bf16', 'max-num-seqs: 1', 'max-model-len: 131072', 'min-p: 0.005']) assert.ok(yaml.includes(`    ${line}\n`), line);
});

test('passerelle : low, high et max ; high reste high', () => {
  const effort = (level) => shapeRequest({ messages: [] }, nemo, level).chat_template_kwargs;
  for (const level of ['low', 'high', 'max']) assert.deepEqual(effort(level), { reasoning_effort: level });
  // Pas de medium dans son gabarit : high par défaut.
  assert.deepEqual(effort(), { reasoning_effort: 'high' });
});
