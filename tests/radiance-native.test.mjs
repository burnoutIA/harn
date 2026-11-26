import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { modelById, ownLauncher } from '../src/catalog.mjs';
import { describe } from '../src/engine.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { RADIANCE_NATIVE_ARMS, recipeFor, startingTuning } from '../src/loading.mjs';
import { DIRS, PORTS } from '../src/paths.mjs';
import { assess } from '../src/planner.mjs';
import { RADIANCE_NATIVE } from '../src/runtimes.mjs';
import { update } from '../src/state.mjs';
import { HEADROOM_MIN_MIB } from '../src/tuner.mjs';

const inkling = modelById('inkling-2-mini-radiance');
const card = (name, vram, vendor) => ({ vramGiB: vram, ramGiB: 64, diskFreeGiB: 500, os: { platform: 'linux' }, primary: { vendor, name, vramMiB: vram * 1024, computeCapability: 8.6 } });
const tools = { nvcc: '13.4', hostCompiler: 'g++', cmake: true, ok: true };

test('Radiance natif : une Radeon RDNA4 de 32 Go sous Linux, cmake ; ni NVIDIA ni RDNA3', () => {
  const r9700 = assess(inkling, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), buildTools: tools });
  assert.equal(r9700.fit, 'full');
  assert.equal(r9700.context, 153600);
  assert.match(assess(inkling, { ...card('NVIDIA GeForce RTX 5090', 32, 'nvidia'), buildTools: tools }).reasons.join(), /RDNA4/);
  assert.match(assess(inkling, card('AMD Radeon RX 7900 XTX', 24, 'amd')).reasons.join(), /RDNA4/);
  assert.match(assess(inkling, card('AMD Radeon RX 9070 XT', 16, 'amd')).reasons.join(), /mémoire graphique/);
  assert.match(assess(inkling, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), buildTools: { ...tools, cmake: false } }).reasons.join(), /cmake/);
  assert.equal(assess(inkling, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), os: { platform: 'win32' } }).fit, 'no');
});

test('fiche : le conteneur .rad à son empreinte, Radiance à un commit figé, vision et échantillonnage', () => {
  assert.ok(ownLauncher(inkling));
  assert.equal(inkling.files.length, 1);
  assert.match(inkling.files[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(inkling.files[0].name.endsWith('.rad'));
  assert.ok(inkling.vision && inkling.reasoning);
  assert.deepEqual(inkling.sampling, { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 });
  assert.match(RADIANCE_NATIVE.commit, /^[0-9a-f]{40}$/);
});

test('lancement : le serveur de Radiance avec une configuration écrite pour ce modèle et ce réglage', () => {
  update((s) => { s.runtimes['radiance-native'] = { exe: '/r/src/build/bin/radiance', home: '/r/src/build/radiance_home', dir: path.join(DIRS.runtime, 'radiance-native') }; });
  const tuning = startingTuning(inkling, {});
  assert.equal(tuning, RADIANCE_NATIVE_ARMS.dspark);
  assert.equal(describe(tuning), RADIANCE_NATIVE_ARMS.dspark.radianceNativeArm);
  const recipe = recipeFor(inkling, tuning);
  assert.equal(recipe.command, '/r/src/build/bin/radiance');
  assert.equal(recipe.args[0], '--config');
  assert.equal(recipe.env.RADIANCE_HOME, '/r/src/build/radiance_home');
  assert.ok(recipe.env.RADIANCE_API_KEY);
  assert.equal(recipe.env.RADIANCE_REL_COMPACT_MIN, '1');
  assert.equal(recipe.env.RADIANCE_REL_VARIANT, '2');
  assert.equal(recipe.health, `http://127.0.0.1:${PORTS.radianceNative}/health`);
  assert.equal(recipe.context, 153600);
  const yaml = readFileSync(recipe.args[1], 'utf8');
  assert.ok(!yaml.includes(recipe.env.RADIANCE_API_KEY), 'la clé reste hors de la configuration');
  assert.match(yaml, /api-key-env: RADIANCE_API_KEY/);
  assert.match(yaml, new RegExp(`port: ${PORTS.radianceNative}\\n`));
  assert.match(yaml, new RegExp(`gpu-headroom-mib: ${HEADROOM_MIN_MIB}\\n`));
  assert.match(yaml, new RegExp(`  ${inkling.id}:\\n    model: "${path.join(DIRS.models, inkling.id, inkling.files[0].name)}"`));
  assert.match(yaml, /max-model-len: 153600\n/);
  assert.match(yaml, /kv-cache-dtype: i8\n/);
  assert.match(yaml, /num-speculative-tokens: 7\n    draft-window: adaptive\n/);
  assert.match(yaml, /temp: 0.6\n    top-p: 0.95\n    top-k: 20\n/);
  // Sans brouillon : aucun bloc proposé, pas de fenêtre.
  update((s) => { s.models[inkling.id] = { paths: { [inkling.files[0].name]: '/ailleurs/i.rad' } }; });
  const plain = readFileSync(recipeFor(inkling, RADIANCE_NATIVE_ARMS.plain).args[1], 'utf8');
  assert.match(plain, /num-speculative-tokens: 0\n/);
  assert.ok(!plain.includes('draft-window'));
  assert.match(plain, /model: "\/ailleurs\/i.rad"/);
});

test('passerelle : le niveau de réflexion passe par chat_template_kwargs, que Radiance donne au gabarit d’Inkling', () => {
  assert.equal(shapeRequest({ messages: [], reasoning_effort: 'none' }, inkling).chat_template_kwargs.reasoning_effort, 'none');
  assert.equal(shapeRequest({ messages: [] }, inkling).chat_template_kwargs.reasoning_effort, 'medium');
});
