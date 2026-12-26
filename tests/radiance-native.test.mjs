import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { modelById, ownLauncher } from '../src/catalog.mjs';
import { describe } from '../src/engine.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { RADIANCE_NATIVE_ARMS, RADIANCE_QWEN4_ARMS, recipeFor, startingTuning } from '../src/loading.mjs';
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
  assert.equal(tuning, RADIANCE_NATIVE_ARMS.dflash2);
  assert.equal(describe(tuning), RADIANCE_NATIVE_ARMS.dflash2.radianceNativeArm);
  const recipe = recipeFor(inkling, tuning);
  assert.equal(recipe.command, '/r/src/build/bin/radiance');
  assert.equal(recipe.args[0], '--config');
  assert.equal(recipe.env.RADIANCE_HOME, '/r/src/build/radiance_home');
  assert.ok(recipe.env.RADIANCE_API_KEY);
  assert.equal(recipe.env.RADIANCE_REL_COMPACT_MIN, undefined);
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
  assert.match(yaml, /    draft-window: adaptive\n    temp/);
  assert.ok(!yaml.includes('num-speculative-tokens'));
  assert.match(yaml, /temp: 0.6\n    top-p: 0.95\n    top-k: 20\n/);
  // Sans brouillon : aucun bloc proposé, pas de fenêtre.
  update((s) => { s.models[inkling.id] = { paths: { [inkling.files[0].name]: '/ailleurs/i.rad' } }; });
  const plain = readFileSync(recipeFor(inkling, RADIANCE_NATIVE_ARMS.plain).args[1], 'utf8');
  assert.match(plain, /num-speculative-tokens: 0\n/);
  assert.ok(!plain.includes('draft-window'));
  assert.match(plain, /model: "\/ailleurs\/i.rad"/);
});

test('passerelle : le niveau de réflexion passe par chat_template_kwargs, que Radiance donne au gabarit d’Inkling', () => {
  assert.equal(shapeRequest({ messages: [] }, inkling, 'off').chat_template_kwargs.reasoning_effort, 'none');
  assert.equal(shapeRequest({ messages: [] }, inkling).chat_template_kwargs.reasoning_effort, 'medium');
});

test('Qwen4 sous Radiance : 200k, DFlash2 avec les copies (correctifs de Spizzerp) puis DFlash2 seul, sans la bande compacte d’Inkling', () => {
  const qwen4 = modelById('qwen4-35b-a3b-radiance');
  assert.ok(ownLauncher(qwen4) && qwen4.vision);
  assert.equal(qwen4.files[0].bytes, 42_790_420_480);
  assert.equal(assess(qwen4, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), buildTools: tools }).context, 200000);
  update((s) => { s.runtimes['radiance-native'] = { exe: '/r/bin/radiance', home: '/r/home', dir: path.join(DIRS.runtime, 'radiance-native') }; });
  const tuning = startingTuning(qwen4, {});
  assert.equal(tuning, RADIANCE_QWEN4_ARMS.copies);
  const recipe = recipeFor(qwen4, tuning);
  assert.equal(recipe.context, 200000);
  const yaml = readFileSync(recipe.args[1], 'utf8');
  assert.match(yaml, /max-model-len: 200000\n/);
  assert.match(yaml, /num-speculative-tokens: 15\n    draft-window: adaptive\n    draft-short-from: 1\n    draft-hybrid: on\n    draft-hybrid-agree: 1\n    checkpoint-draft-window: true\n/);
  assert.match(yaml, /temp: 1\n    top-p: 0.95\n    top-k: 20\n/);
  const plain = readFileSync(recipeFor(qwen4, RADIANCE_QWEN4_ARMS.dflash2).args[1], 'utf8');
  assert.match(plain, /    draft-window: adaptive\n/);
  assert.ok(!plain.includes('draft-hybrid') && !plain.includes('num-speculative-tokens'));
  // Réflexion coupée par les options du gabarit (Gerty) : aucun effort ajouté, le gabarit refuserait.
  for (const extra of [{}, { reasoning_effort: 'high' }]) {
    assert.deepEqual(shapeRequest({ messages: [], chat_template_kwargs: { enable_thinking: false }, ...extra }, qwen4).chat_template_kwargs, { enable_thinking: false });
  }
  assert.equal(shapeRequest({ messages: [], chat_template_kwargs: { enable_thinking: false } }, modelById('inkling-2-mini-radiance')).chat_template_kwargs.reasoning_effort, 'none');
  // Le gabarit de Qwen4 n'a pas medium : la passerelle demande high.
  assert.equal(shapeRequest({ messages: [] }, qwen4).chat_template_kwargs.reasoning_effort, 'high');
});

test('Radiance 2.5.0 + correctifs : version publiée, arbre vérifié, correctifs présents dans Harn', async () => {
  const { existsSync } = await import('node:fs');
  assert.equal(RADIANCE_NATIVE.repo, 'StillDeadcode/radiance');
  assert.equal(RADIANCE_NATIVE.tag, 'v2.5.0');
  assert.match(RADIANCE_NATIVE.tree, /^[0-9a-f]{40}$/);
  for (const name of RADIANCE_NATIVE.patches) assert.ok(existsSync(new URL(`../src/assets/radiance-native/${name}`, import.meta.url)), name);
  assert.deepEqual(RADIANCE_NATIVE.archs, ['inkling2', 'qwen4exp_fp8']);
});
