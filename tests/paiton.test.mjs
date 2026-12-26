import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { modelById, ownLauncher } from '../src/catalog.mjs';
import { describe } from '../src/engine.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { PAITON_TUNING, recipeFor, startingTuning } from '../src/loading.mjs';
import { DIRS, PORTS } from '../src/paths.mjs';
import { assess } from '../src/planner.mjs';
import { PAITON_ASSETS, PAITON_IMAGES } from '../src/runtimes.mjs';
import { update } from '../src/state.mjs';

const qwen4 = modelById('qwen4-35b-a3b-paiton');
const card = (name, vram, vendor) => ({ vramGiB: vram, ramGiB: 128, diskFreeGiB: 500, podman: '5.4.0', os: { platform: 'linux' }, primary: { vendor, name, vramMiB: vram * 1024 } });

test('Paiton : la R9700 seule, sous Linux, avec Podman', () => {
  const r9700 = assess(qwen4, card('AMD Radeon AI PRO R9700', 31.8, 'amd'));
  assert.equal(r9700.fit, 'full');
  assert.equal(r9700.context, 262144);
  assert.match(assess(qwen4, card('AMD Radeon RX 9070 XT', 16, 'amd')).reasons.join(), /R9700/);
  assert.match(assess(qwen4, card('NVIDIA GeForce RTX 5090', 32, 'nvidia')).reasons.join(), /R9700/);
  assert.match(assess(qwen4, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), podman: null }).reasons.join(), /Podman/);
  assert.match(assess(qwen4, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), ramGiB: 32 }).reasons.join(), /RAM/);
  assert.equal(assess(qwen4, { ...card('AMD Radeon AI PRO R9700', 31.8, 'amd'), os: { platform: 'win32' } }).fit, 'no');
});

test('fiche : image figée par son empreinte, poids 4 bits, vision et réflexion', () => {
  assert.ok(ownLauncher(qwen4));
  const pinned = PAITON_IMAGES[qwen4.paitonImage];
  assert.match(pinned.image, /@sha256:[0-9a-f]{64}$/);
  assert.equal(qwen4.paitonWeights, '4bit');
  assert.ok(qwen4.vision && qwen4.reasoning);
  assert.deepEqual(qwen4.reasoningLevels, ['low', 'high', 'xhigh']);
});

test('lancement : serve.sh avec l’image, models/<id> comme cache, la clé par l’environnement', () => {
  update((s) => { s.runtimes.paiton = { kind: 'paiton', image: PAITON_IMAGES[qwen4.paitonImage].image }; });
  const tuning = startingTuning(qwen4, {});
  assert.equal(tuning, PAITON_TUNING);
  assert.equal(describe(tuning), PAITON_TUNING.paitonArm);
  const recipe = recipeFor(qwen4, tuning);
  assert.equal(recipe.command, 'bash');
  assert.equal(recipe.args[0], path.join(PAITON_ASSETS, 'serve.sh'));
  assert.equal(recipe.env.CACHE_DIR, path.join(DIRS.models, qwen4.id));
  assert.equal(recipe.env.SERVED, qwen4.id);
  assert.equal(recipe.env.WEIGHTS, '4bit');
  assert.equal(recipe.env.CTX, '262144');
  assert.equal(recipe.env.VISION, '1');
  assert.ok(recipe.env.VLLM_API_KEY);
  assert.equal(recipe.health, `http://127.0.0.1:${PORTS.paiton}/health`);
  assert.equal(recipe.context, 262144);
  const serve = readFileSync(recipe.args[0], 'utf8');
  // La clé ne figure jamais en valeur sur la ligne de commande de podman.
  assert.match(serve, /-e HARN_API_KEY \\/);
  assert.match(serve, /--device \/dev\/dri /);
  assert.match(serve, /--offline --weights/);
});

test('passerelle : enable_thinking accompagne toujours le niveau d’effort, medium devient high', () => {
  const thinking = shapeRequest({ messages: [], reasoning_effort: 'xhigh' }, qwen4);
  assert.deepEqual(thinking.chat_template_kwargs, { reasoning_effort: 'high', enable_thinking: true });
  const off = shapeRequest({ messages: [] }, qwen4, 'off');
  assert.deepEqual(off.chat_template_kwargs, { enable_thinking: false });
  // vLLM : les seuls champs OpenAI, et le compte exact de tokens dans chaque morceau.
  const streamed = shapeRequest({ messages: [], stream: true, top_k: 5 }, qwen4);
  assert.equal(streamed.top_k, undefined);
  assert.equal(streamed.stream_options.continuous_usage_stats, true);
});

test('prêt : la santé de vLLM ne suffit pas, la ligne de fin de mise en route est attendue', () => {
  update((s) => { s.runtimes.paiton = { kind: 'paiton', image: PAITON_IMAGES[qwen4.paitonImage].image }; });
  const { readyLine } = recipeFor(qwen4, PAITON_TUNING);
  assert.ok(readyLine.test('Paiton warm-up: 5 s\nPaiton Qwen4-35B-A3B: ready on port 8000\n'));
  assert.ok(!readyLine.test('(APIServer pid=7) INFO: Application startup complete.\nPaiton warm-up: 1 request'));
});
