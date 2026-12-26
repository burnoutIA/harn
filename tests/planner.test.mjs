import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { MODELS, modelById } from '../src/catalog.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { makePlan, pickBackend } from '../src/planner.mjs';

const machine = (vramGiB, ramGiB, vendor = 'nvidia', cuda = '13.4') => ({
  vramGiB, ramGiB, diskFreeGiB: 500, gitBash: true, cpu: { physical: 8, model: 'x' },
  primary: vendor ? { vendor, name: { 24: 'NVIDIA GeForce RTX 3090', 16: 'NVIDIA GeForce RTX 4060 Ti', 12: 'NVIDIA GeForce RTX 5070' }[vramGiB] ?? 'gpu', vramMiB: vramGiB * 1024, cuda, computeCapability: 8.6 } : null,
});

test('moins de 8 Go de VRAM : Bonsai', () => {
  assert.match(makePlan(machine(6, 16)).firstModel, /bonsai2/);
  assert.match(makePlan(machine(0, 8, null)).firstModel, /bonsai2-1bit/);
});

test('sous Linux : Strata proposé comme sous Windows', () => {
  const linux = makePlan({ ...machine(24, 128), os: { platform: 'linux' } });
  const windows = makePlan({ ...machine(24, 128), os: { platform: 'win32' } });
  // Sous Linux, les moteurs compilés ici passent en plus : sur une RTX 30, Qwen4 ATX sous llamAmpere
  // devance le Flash-Next.
  // La plus intelligente des quantifications qui tiennent (IQ3_S), même un peu plus lente que l'IQ2_XS.
  assert.equal(windows.upgradeModel, 'swift15-flashnext-iq3s-strata');
  assert.equal(linux.upgradeModel, 'qwen4-35b-a3b-atx-llamampere');
  assert.equal(windows.verdicts.find((v) => v.id === 'qwen4-35b-a3b-atx-llamampere').fit, 'no');
  assert.equal(windows.verdicts.find((v) => v.id === 'inkling-2-mini-sq-20').fit, 'no');
  assert.ok(linux.verdicts.some((v) => /strata/.test(v.id) && v.fit !== 'no'));
});

test('Strata sur Radeon : la R9700 oui, une RX 6600 non', () => {
  const amd = (name) => makePlan({ ...machine(32, 128), os: { platform: 'linux' }, primary: { vendor: 'amd', name, vramMiB: 32 * 1024 } });
  assert.ok(amd('AMD Radeon AI PRO R9700').verdicts.some((v) => /strata/.test(v.id) && v.fit !== 'no'));
  assert.ok(amd('AMD Radeon RX 6600').verdicts.filter((v) => /strata/.test(v.id)).every((v) => v.fit === 'no'));
});

test('contexte affiché : celui du réglage retenu par le banc, l’estimation sinon', () => {
  const hw = { ...machine(32, 128), os: { platform: 'linux' }, primary: { vendor: 'amd', name: 'AMD Radeon AI PRO R9700', vramMiB: 32 * 1024 } };
  const id = 'qwen3-8-27b-gguf-ud-q4-k-m';
  const estimated = makePlan(hw).verdicts.find((v) => v.id === id).context;
  const benched = makePlan(hw, {}, { [id]: { tuning: { context: 120832 }, bench: { winner: { tps: 87.3 } } } }).verdicts.find((v) => v.id === id);
  assert.equal(benched.context, 120832);
  assert.equal(benched.contextEstimated, estimated);
  assert.equal(makePlan(hw, {}, { [id]: { tuning: { context: 120832 } } }).verdicts.find((v) => v.id === id).context, estimated, 'sans banc : l’estimation');
});

test('sous Linux sans Python venv : Strata hors de portée, avec la commande à lancer', () => {
  const plan = makePlan({ ...machine(24, 128), os: { platform: 'linux' }, python: { ok: false } });
  const strata = plan.verdicts.filter((v) => /strata/.test(v.id));
  assert.ok(strata.every((v) => v.fit === 'no' && v.reasons.some((r) => /python3-venv/.test(r))));
});

test('HyperQwen : 128k sur une 24 Go sous Linux, jamais en premier modèle', () => {
  const plan = makePlan({ ...machine(24, 128), os: { platform: 'linux' } });
  const verdict = plan.verdicts.find((v) => v.id === 'qwen3-8-27b-hyperqwen');
  assert.equal(verdict.fit, 'full');
  assert.equal(verdict.context, 131072);
  assert.notEqual(plan.firstModel, 'qwen3-8-27b-hyperqwen');
});

test('HyperQwen hors de portée sous Windows et sur une 16 Go', () => {
  const windows = makePlan({ ...machine(24, 128), os: { platform: 'win32' } });
  const small = makePlan({ ...machine(16, 64), os: { platform: 'linux' } });
  for (const plan of [windows, small]) assert.equal(plan.verdicts.find((v) => v.id === 'qwen3-8-27b-hyperqwen').fit, 'no');
});

test('Gemma Challenge : 4k sur une 24 Go sous Linux, jamais ni cible ni premier modèle', () => {
  const plan = makePlan({ ...machine(24, 128), os: { platform: 'linux' } });
  const verdict = plan.verdicts.find((v) => v.id === 'gemma-4-e4b-challenge');
  assert.equal(verdict.fit, 'full');
  assert.equal(verdict.context, 4096);
  assert.equal(verdict.meetsContext, false);
  for (const role of [plan.firstModel, plan.targetModel, plan.upgradeModel]) assert.notEqual(role, 'gemma-4-e4b-challenge');
  const windows = makePlan({ ...machine(24, 128), os: { platform: 'win32' } });
  assert.equal(windows.verdicts.find((v) => v.id === 'gemma-4-e4b-challenge').fit, 'no');
});

test('Gemma 4 E4B QAT (moteur du challenge) : 131k sur une 24 Go sous Linux, jamais en premier modèle', () => {
  const plan = makePlan({ ...machine(24, 128), os: { platform: 'linux' } });
  const verdict = plan.verdicts.find((v) => v.id === 'gemma-4-e4b-qat-vllm');
  assert.equal(verdict.fit, 'full');
  assert.equal(verdict.context, 131072);
  assert.notEqual(plan.firstModel, 'gemma-4-e4b-qat-vllm');
  const small = makePlan({ ...machine(16, 64), os: { platform: 'linux' } });
  assert.equal(small.verdicts.find((v) => v.id === 'gemma-4-e4b-qat-vllm').fit, 'no');
});

test('sous macOS : pas de Strata', () => {
  const plan = makePlan({ ...machine(24, 128), os: { platform: 'darwin' } });
  assert.ok(plan.verdicts.filter((v) => /strata/.test(v.id)).every((v) => v.fit === 'no'));
});

test('16 Go de VRAM : le 27B GSQ-RCO qui atteint 100k', () => {
  assert.match(makePlan(machine(16, 32)).firstModel, /swift15-q27-/);
  assert.ok(makePlan(machine(16, 32)).verdicts.find((v) => v.id === makePlan(machine(16, 32)).firstModel).context >= 100 * 1024);
});

test('objectif : contexte entre 100k et 150k', () => {
  const plan = makePlan(machine(24, 32));
  const target = plan.verdicts.find((v) => v.id === plan.targetModel);
  assert.ok(target.context >= 100 * 1024 && target.context <= 150 * 1024);
});

test('petite carte + beaucoup de RAM : Flash-Next via Strata visé', () => {
  assert.match(makePlan(machine(12, 64)).targetModel, /flashnext.*strata/);
  assert.ok(makePlan(machine(12, 32)).advice);
});

test('24 Go : IQ3_S d’abord, Flash-Next Strata proposé si la RAM suit', () => {
  const plan = makePlan(machine(24, 128));
  assert.equal(plan.firstModel, 'swift15-q27-iq3s-mtp');
  // Sans mesure, Qwen4 ATX sous llamAmpere (RTX 30, compilé ici) mène la note globale estimée ; comme
  // Strata, il attend une compilation et ~43 Go : proposé ensuite, pas installé d'abord.
  // Entre Flash-Next, l'IQ2_XS passe devant.
  assert.equal(plan.upgradeModel, 'qwen4-35b-a3b-atx-llamampere');
  const flash = (p) => p.verdicts.filter((v) => /swift15-flashnext/.test(v.id) && v.fit !== 'no').sort((a, b) => b.rating - a.rating)[0]?.id;
  assert.equal(flash(plan), 'swift15-flashnext-iq2xs-strata');
  // 32 Go suffisent sur une 3090 (mode faible RAM de Strata : la carte garde 19 Go d'experts) ;
  // avec 16 Go, seul le Coder (moitié des experts) passe encore.
  assert.equal(flash(makePlan(machine(24, 32))), 'swift15-flashnext-iq2xs-strata');
  assert.doesNotMatch(makePlan(machine(24, 16)).upgradeModel ?? '', /swift15-flashnext/);
  assert.equal(makePlan(machine(24, 16)).firstModel, 'swift15-q27-iq3s-mtp');
});

test('Strata en mode faible RAM : 5060 Ti 16 Go + 32 Go, experts en partie sur le SSD', () => {
  const m = machine(16, 31.8);
  const plan = makePlan({ ...m, vramGiB: 15.9, primary: { ...m.primary, name: 'NVIDIA GeForce RTX 5060 Ti', computeCapability: 12.0 } });
  const iq2 = plan.verdicts.find((v) => v.id === 'swift15-flashnext-iq2xs-strata');
  assert.equal(iq2.fit, 'full');
  assert.ok(iq2.tps >= 45 && iq2.tps <= 55);  // 50 tok/s mesurés
  assert.equal(plan.verdicts.find((v) => v.id === 'swift15-flashnext-iq3xxs-strata').fit, 'no');
  assert.match(plan.advice, /48 Go.*IQ3_XXS/);
  assert.equal(makePlan(machine(12, 32)).verdicts.find((v) => v.id === 'swift15-flashnext-iq2xs-strata').fit, 'no');
  // Le Coder (23,4 Go d'experts) tient en RAM avec 32 Go, sans SSD.
  assert.equal(plan.verdicts.find((v) => v.id === 'flashnext-coder-iq1m-strata').fit, 'full');
  assert.equal(makePlan(machine(12, 32)).verdicts.find((v) => v.id === 'flashnext-coder-iq1m-strata').fit, 'full');
});

test('Strata IQ3_S : sur 128 Go, pas sur 32 Go avec une carte de 24 Go', () => {
  const iq3s = (plan) => plan.verdicts.find((v) => v.id === 'swift15-flashnext-iq3s-strata');
  assert.equal(iq3s(makePlan(machine(24, 128))).fit, 'full');
  assert.equal(iq3s(makePlan(machine(24, 32))).fit, 'no');
  // Plus lent que l'IQ2_XS au même Strata.
  assert.ok(iq3s(makePlan(machine(24, 128))).tps < makePlan(machine(24, 128)).verdicts.find((v) => v.id === 'swift15-flashnext-iq2xs-strata').tps);
});

test('Strata exige NVIDIA', () => {
  const plan = makePlan(machine(24, 128, 'amd'));
  assert.equal(plan.verdicts.find((v) => v.id === 'swift15-flashnext-iq3xxs-strata').fit, 'no');
});

test('backend selon le pilote', () => {
  assert.equal(pickBackend(machine(24, 64, 'nvidia', '13.4')).id, 'cuda13');
  assert.equal(pickBackend(machine(24, 64, 'nvidia', '12.8')).id, 'cuda12');
  assert.equal(pickBackend(machine(24, 64, 'nvidia', '11.8')).id, 'vulkan');
  assert.equal(pickBackend(machine(16, 32, 'amd')).id, 'vulkan');
  assert.equal(pickBackend(machine(0, 16, null)).id, 'cpu');
});

test('raisonnement : medium par défaut, niveaux du client traduits', () => {
  const model = modelById('swift15-q27-iq3s-mtp');
  assert.equal(shapeRequest({ messages: [] }, model).chat_template_kwargs.reasoning_effort, 'medium');
  assert.equal(shapeRequest({}, model, 'xhigh').chat_template_kwargs.reasoning_effort, 'xhigh');
  assert.equal(shapeRequest({}, model, 'off').chat_template_kwargs.enable_thinking, false);
  assert.equal(shapeRequest({ reasoning_effort: 'low' }, model).reasoning_effort, undefined);
  assert.equal(shapeRequest({ stream: true }, model).stream_options.include_usage, true);
});

test('vLLM en flux : le compte de tokens dans chaque morceau, pas pour llama-server', () => {
  for (const id of ['qwen3-8-27b-hyperqwen', 'gemma-4-e4b-qat-vllm']) assert.equal(shapeRequest({ stream: true }, modelById(id)).stream_options.continuous_usage_stats, true);
  assert.equal(shapeRequest({ stream: true }, modelById('swift15-q27-iq3s-mtp')).stream_options.continuous_usage_stats, undefined);
});

import { gpuProfile, mtpPlan, backendCandidates } from '../src/levers.mjs';

const named = (name, cc, vram = 24, vendor = 'nvidia') => ({ vramGiB: vram, ramGiB: 64, primary: { vendor, name, vramMiB: vram * 1024, cuda: '13.4', computeCapability: cc } });

test('architecture et classe de bande passante', () => {
  assert.deepEqual([gpuProfile(named('NVIDIA GeForce RTX 5090', 12.0, 32)).arch, gpuProfile(named('NVIDIA GeForce RTX 5090', 12.0, 32)).bandwidthClass], ['blackwell', 'high']);
  assert.equal(gpuProfile(named('NVIDIA GeForce RTX 3090', 8.6)).bandwidthClass, 'mid');
  assert.equal(gpuProfile(named('NVIDIA GeForce RTX 4060 Ti', 8.9, 16)).bandwidthClass, 'low');
  assert.equal(gpuProfile(named('NVIDIA GeForce RTX 4090 Laptop GPU', 8.9, 16)).laptop, true);
  assert.equal(gpuProfile(named('NVIDIA GeForce RTX 2080', 7.5, 8)).flashAttentionUncertain, true);
});

test('MTP : seuil sur cartes lentes, pas sur cartes rapides', () => {
  assert.deepEqual(mtpPlan(gpuProfile(named('NVIDIA GeForce RTX 4060 Ti', 8.9, 16))).base, { n: 2, pMin: 0.7 });
  assert.equal(mtpPlan(gpuProfile(named('NVIDIA GeForce RTX 5090', 12.0, 32))).base.pMin, 0);
});

test('Radeon RDNA 3/4 : Vulkan et HIP mesurés', () => {
  const amd = named('AMD Radeon RX 7900 XTX', 0, 24, 'amd');
  assert.deepEqual(backendCandidates(amd, gpuProfile(amd)), ['vulkan', 'hip']);
});

test('Radeon sous Linux : HIP seulement si ROCm est installé', () => {
  const r9700 = { ...named('AMD Radeon AI PRO R9700', 0, 32, 'amd'), os: { platform: 'linux' }, rocm: null };
  const profile = gpuProfile(r9700);
  assert.deepEqual([profile.arch, profile.bandwidth], ['rdna4', 640]);
  assert.deepEqual(backendCandidates(r9700, profile), ['vulkan']);
  assert.deepEqual(backendCandidates({ ...r9700, rocm: { version: '7.1.0' } }, profile), ['vulkan', 'hip']);
});

test('échelle commune : le score du banc remplace la note estimée', () => {
  const m = machine(24, 16);
  const target = makePlan(m).targetModel;
  // Un modèle testé plus bas que son estimation perd sa place.
  const plan = makePlan(m, { [target]: 60 });
  assert.notEqual(plan.targetModel, target);
  assert.equal(plan.verdicts.find((v) => v.id === target).tested, true);
});

test('deux modèles au même nom : on affiche ce qui les distingue', async () => {
  const { variantOf } = await import('../src/catalog.mjs');
  const twin = (id, repo, extra = {}) => ({ id, name: 'Qwen3.8-27B', variant: 'Q4_K_M', repo, files: [], ...extra });
  const added = [twin('a', 'unsloth/Qwen3.8-27B-GGUF'), twin('b', 'bartowski/Qwen3.8-27B-GGUF'), twin('c', 'bartowski/Qwen3.8-27B-GGUF', { dflash: {} }), twin('d', 'bartowski/Qwen3.8-27B-GGUF')];
  MODELS.push(...added);
  try {
    assert.deepEqual(added.map(variantOf), ['Q4_K_M · unsloth', 'Q4_K_M · bartowski', 'Q4_K_M · bartowski · DFlash', 'Q4_K_M · bartowski · 2']);
    assert.equal(variantOf(MODELS[0]), MODELS[0].variant);
  } finally {
    MODELS.splice(MODELS.length - added.length, added.length);
  }
});

test('« Meilleur choix ici » suit la note globale mesurée, pas l’intelligence seule', () => {
  const profile = (score, tps, context) => ({ iq: { version: 3, score }, bench: { winner: { tps } }, tuning: { context } });
  // Même intelligence mesurée : le plus gros (125B) passe devant le plus rapide (27B).
  // (Tous les autres mesurés plus bas, pour que seuls les deux comparés restent en tête.)
  const low = MODELS.map((m) => m.id).filter((id) => !['swift15-flashnext-iq3xxs-strata', 'swift15-q27-iq2xs-mtp'].includes(id));
  const profiles = { 'swift15-flashnext-iq3xxs-strata': profile(100, 90, 131072), 'swift15-q27-iq2xs-mtp': profile(100, 190, 153600), ...Object.fromEntries(low.map((id) => [id, profile(80, 84, 131072)])) };
  const scores = { 'swift15-flashnext-iq3xxs-strata': 100, 'swift15-q27-iq2xs-mtp': 100, ...Object.fromEntries(low.map((id) => [id, 80])) };
  assert.equal(makePlan(machine(24, 128), scores, profiles).targetModel, 'swift15-flashnext-iq3xxs-strata');
});

test('toutes les couches sur la carte, --fit seulement pour un modèle partagé', async () => {
  const { defaultTuning, llamaArgs } = await import('../src/engine.mjs');
  const model = modelById('swift15-q27-iq3s-mtp');
  const hw = machine(24, 64);
  const files = { model: 'm.gguf' };
  const full = llamaArgs(model, files, defaultTuning(model, 131072, hw), hw);
  assert.equal(full[full.indexOf('-ngl') + 1], '999');
  assert.equal(full[full.indexOf('--fit') + 1], 'off');
  const shared = llamaArgs(model, files, { ...defaultTuning(model, 131072, hw), layers: 'auto', fitTargetMiB: 1792 }, hw);
  assert.equal(shared[shared.indexOf('-ngl') + 1], 'auto');
});

test('fichiers ATX sous llamAmpere : le moteur règle KV, brouillon et lots ; Harn passe --ple et la vision', async () => {
  const { llamaArgs } = await import('../src/engine.mjs');
  const { selfArmTuning } = await import('../src/loading.mjs');
  const model = modelById('qwen4-35b-a3b-atx-llamampere');
  const hw = { ...machine(24, 32), os: { platform: 'linux' } };
  const files = { model: 'm.gguf', mmproj: 'v.gguf', ple: ['ple.gguf'] };
  const auto = llamaArgs(model, files, selfArmTuning(model, 'auto', 153600), hw);
  for (const flag of ['-b', '-ub', '--cache-type-k', '--spec-type', '-ngl']) assert.ok(!auto.includes(flag), flag);
  assert.equal(auto[auto.indexOf('--ple') + 1], 'ple.gguf');
  assert.equal(auto[auto.indexOf('--mmproj') + 1], 'v.gguf');
  assert.equal(auto[auto.indexOf('-c') + 1], '153600');
  const mtp = llamaArgs(model, files, selfArmTuning(model, 'mtp', 153600), hw);
  assert.equal(mtp[mtp.indexOf('--spec-type') + 1], 'draft-mtp-adaptive');
});

test('migration v2 : `layers` déduit des anciens réglages, état plus récent laissé tel quel', async () => {
  const { migrate, SCHEMA_VERSION } = await import('../src/migrations.mjs');
  const old = migrate({ version: 1, profiles: { a: { tuning: { fitTargetMiB: 1792 } }, b: { tuning: { fitTargetMiB: 1024 } }, c: {} } });
  assert.equal(old.profiles.a.tuning.layers, 'auto');
  assert.equal(old.profiles.b.tuning.layers, 'all');
  assert.equal(old.version, SCHEMA_VERSION);
  assert.equal(migrate({ version: SCHEMA_VERSION + 5 }).version, SCHEMA_VERSION + 5);
});

test('migration v3 : lots de 4096 pour les seuls modèles partagés avec la RAM', async () => {
  const { migrate } = await import('../src/migrations.mjs');
  const state = migrate({ version: 2, profiles: {
    moe: { tuning: { layers: 'auto', batch: 1024, ubatch: 512 } },
    carte: { tuning: { layers: 'all', batch: 1024, ubatch: 512 } },
  } });
  assert.deepEqual([state.profiles.moe.tuning.batch, state.profiles.moe.tuning.ubatch], [4096, 4096]);
  assert.equal(state.profiles.carte.tuning.ubatch, 512);
});

test('llamAmpere : KV K/V distincts, cache de prompts aligné sur l’officiel', async () => {
  const { defaultTuning, describe, llamaArgs } = await import('../src/engine.mjs');
  const model = modelById('swift15-q27-iq3s-mtp');
  const hw = machine(24, 64);
  const tuning = { ...defaultTuning(model, 131072, hw), fork: 'llamampere', kv: 'tq5_0', kvV: 'turbo4' };
  const args = llamaArgs(model, { model: 'm.gguf' }, tuning, hw);
  assert.equal(args[args.indexOf('--cache-type-k') + 1], 'tq5_0');
  assert.equal(args[args.indexOf('--cache-type-v') + 1], 'turbo4');
  assert.ok(args.includes('--no-cache-disk'));
  assert.match(describe(tuning), /KV tq5_0\/turbo4.*llamAmpere/);
});

test('llamAmpere proposé seulement aux RTX 30 sous Linux avec les outils', async () => {
  const { llamAmpereEligible } = await import('../src/levers.mjs');
  const tools = { ok: true, nvcc: '12.4', cmake: true, hostCompiler: 'g++-13' };
  assert.ok(llamAmpereEligible({ ...machine(24, 64), os: { platform: 'linux' }, buildTools: tools }));
  assert.ok(!llamAmpereEligible({ ...machine(24, 64), os: { platform: 'win32' }, buildTools: tools }));
  assert.ok(!llamAmpereEligible({ ...machine(24, 64), os: { platform: 'linux' }, buildTools: { ...tools, ok: false } }));
});

test('échec de chargement : architecture inconnue = définitif, manque de mémoire = on réessaie', async () => {
  const { loadFailure } = await import('../src/engine.mjs');
  assert.match(loadFailure("E llama_model_load: error loading model: unknown model architecture: 'xing4_0'\n", 'Xing4'), /architecture « xing4_0 » de Xing4/);
  assert.equal(loadFailure('E ggml_backend_cuda_buffer_type_alloc_buffer: allocating 2048 MiB on device 0: cudaMalloc failed: out of memory\nE llama_model_load: error loading model: failed to allocate buffer\n'), null);
  assert.equal(loadFailure('I srv llama_server: model loaded\n'), null);
});

test('architectures d’un moteur lues dans llama-arch.cpp', async () => {
  const { parseArchs } = await import('../src/engines.mjs');
  const source = 'static const std::map<llm_arch, const char *> LLM_ARCH_NAMES = {\n    { LLM_ARCH_LLAMA,  "llama" },\n    { LLM_ARCH_QWEN35, "qwen35" },\n    { LLM_ARCH_UNKNOWN, "(unknown)" },\n};';
  assert.deepEqual(parseArchs(source), ['llama', 'qwen35', '(unknown)']);
});

test('fiches moteur : llamAmpere proposé au banc sur RTX 30 Linux, l’officiel face à un fork', async () => {
  const { alternates } = await import('../src/engines.mjs');
  const { gpuProfile } = await import('../src/levers.mjs');
  const model = modelById('swift15-q27-iq3s-mtp');
  const tools = { ok: true, nvcc: '12.4', cmake: true, hostCompiler: 'g++-13' };
  const linux = { ...machine(24, 64), os: { platform: 'linux' }, buildTools: tools };
  const profile = gpuProfile(linux);
  const official = { context: 131072, backend: 'cuda12', kv: 'q8_0', spec: { type: 'mtp', n: 3, pMin: 0 } };

  const fromOfficial = await alternates(model, official, profile, linux);
  assert.deepEqual(fromOfficial.map((a) => a.id), ['llamampere']);
  const [compressed, plain] = fromOfficial[0].arms('cuda12');
  assert.equal(compressed.fork, 'llamampere');
  assert.equal(compressed.kvV, 'turbo4');
  assert.equal(plain.spec.n, 'auto');

  const fromFork = await alternates(model, { ...compressed }, profile, linux);
  assert.deepEqual(fromFork.map((a) => a.id), ['llama']);
  const [back] = fromFork[0].arms('cuda12');
  assert.equal(back.fork, undefined);
  assert.equal(back.kv, 'q8_0');
  assert.equal(back.kvV, undefined);
  assert.equal(typeof back.spec.n, 'number');

  assert.deepEqual(await alternates(model, official, profile, { ...linux, os: { platform: 'win32' } }), []);
  assert.deepEqual(await alternates({ ...model, engine: 'prism' }, official, profile, linux), []);
});

test('GGUF qui annonce une couche MTP absente : métadonnée corrigée, sans anticipation', async () => {
  const { defaultTuning, llamaArgs } = await import('../src/engine.mjs');
  const model = { ...modelById('swift15-q27-iq3s-mtp'), profile: { arch: 'xing4_0', mtp: true } };
  const hw = machine(24, 64);
  const args = llamaArgs(model, { model: 'm.gguf' }, { ...defaultTuning(model, 131072, hw), noNextn: true }, hw);
  assert.equal(args[args.indexOf('--override-kv') + 1], 'xing4_0.nextn_predict_layers=int:0');
  assert.equal(args[args.indexOf('--spec-type') + 1], 'none');
});

test('banc : seuil de bruit, pondération selon l’usage', async () => {
  const { isBetter, weightedHarmonic, USAGE_WEIGHTS } = await import('../src/tuner.mjs');
  const current = { ok: true, tps: 80, spread: 0.01 };
  assert.equal(isBetter({ ok: true, tps: 81.6, spread: 0.01 }, current), false, '2 % : dans le bruit');
  assert.equal(isBetter({ ok: true, tps: 83, spread: 0.01 }, current), true, '3,75 % : au-delà');
  assert.equal(isBetter({ ok: true, tps: 85, spread: 0.08 }, current), false, 'mesure trop dispersée pour trancher');
  assert.equal(isBetter({ ok: false, tps: 200 }, current), false, 'marge VRAM insuffisante');
  // Dominance (banc du 2026-11-13, DFlash2 n=7 contre MTP3) : dispersé, mais meilleur sur chaque charge.
  const mtp3 = { ok: true, tps: 70, spread: 0.14, workloads: [{ workload: 'code', tps: 84.7 }, { workload: 'prose', tps: 49.8 }] };
  const dflash7 = { ok: true, tps: 87.4, spread: 0.3, workloads: [{ workload: 'code', tps: 115.2 }, { workload: 'prose', tps: 55.9 }] };
  assert.equal(isBetter(dflash7, mtp3), true, 'meilleur partout : retenu malgré la dispersion');
  const mixed = { ...dflash7, workloads: [{ workload: 'code', tps: 140 }, { workload: 'prose', tps: 42 }] };
  assert.equal(isBetter(mixed, mtp3), false, 'recule de 16 % en prose : la dispersion décide');
  // Banc suivant : n=7 contre n=4, +22 % en code, égalité en prose (−0,5 %), +11 % pondéré.
  const dflash4 = { ok: true, tps: 78.4, spread: 0.12, workloads: [{ workload: 'code', tps: 94.3 }, { workload: 'prose', tps: 56.2 }] };
  const dflash7b = { ok: true, tps: 87.3, spread: 0.3, workloads: [{ workload: 'code', tps: 115.1 }, { workload: 'prose', tps: 55.9 }] };
  assert.equal(isBetter(dflash7b, dflash4), true, 'égalité dans le bruit sur une charge, net gain ailleurs');
  // Net gain pondéré contre un petit recul (Uncensored Q4_K_M, 2026-11-14) : retenu ; un recul de plus de 10 % : non.
  const vulkan = { ok: true, tps: 71.7, spread: 0.1, workloads: [{ workload: 'code', tps: 89.4 }, { workload: 'prose', tps: 49.1 }] };
  const ad6 = { ok: true, tps: 81.5, spread: 0.2, workloads: [{ workload: 'code', tps: 119.3 }, { workload: 'prose', tps: 46.9 }] };
  assert.equal(isBetter(ad6, vulkan), true, '+14 % pondéré, prose −4,5 %');
  assert.equal(isBetter({ ...ad6, workloads: [{ workload: 'code', tps: 140 }, { workload: 'prose', tps: 43 }] }, vulkan), false, 'prose −12 %');
  assert.equal(isBetter({ ...dflash7, workloads: [{ workload: 'code', tps: 115.2 }] }, mtp3), false, 'une seule charge en commun ne suffit pas');
  const results = [{ workload: 'code', tps: 110 }, { workload: 'prose', tps: 60 }];
  assert.ok(weightedHarmonic(results, USAGE_WEIGHTS.code) > weightedHarmonic(results, USAGE_WEIGHTS.balanced));
  assert.ok(weightedHarmonic(results, USAGE_WEIGHTS.prose) < weightedHarmonic(results, USAGE_WEIGHTS.balanced));
});

test('estimations calées à 100k sur les modèles déjà mesurés de la même famille', async () => {
  const { measuredAt100k } = await import('../src/planner.mjs');
  // 100 tok/s à 4k, 80 à 32k : le temps par token croît linéairement, ~54 à 100k.
  const bench = { winner: { id: 'arm1', tps: 100 }, arms: [{ id: 'arm1', workloads: [{ workload: 'code', tps: 100, promptTokens: 4096 }] }], depth: { tokens: 32768, tps: 80 } };
  const at100k = measuredAt100k(bench);
  assert.ok(at100k > 53 && at100k < 55, `${at100k}`);
  assert.equal(measuredAt100k({ winner: { id: 'arm1', tps: 100 }, arms: bench.arms }), null, 'sans profondeur : pas de calage');

  const hw = machine(24, 64);
  const raw = makePlan(hw);
  const measuredId = 'swift15-q27-iq3s-mtp';
  const estimate = raw.verdicts.find((v) => v.id === measuredId).tps;
  const other = raw.verdicts.find((v) => v.id !== measuredId && v.fit === 'full' && v.tps && !modelById(v.id).moe && modelById(v.id).engine === 'llama');
  const scaled = { ...bench, depth: { tokens: 32768, tps: 80 * (estimate * 0.6) / at100k }, arms: [{ id: 'arm1', workloads: [{ workload: 'code', tps: 100 * (estimate * 0.6) / at100k, promptTokens: 4096 }] }] };
  const plan = makePlan(hw, {}, { [measuredId]: { bench: scaled } });
  assert.ok(Math.abs(plan.calibration.dense - 0.6) < 0.01, `${plan.calibration.dense}`);
  assert.equal(plan.verdicts.find((v) => v.id === other.id).tps, Math.round(other.tps * plan.calibration.dense));
  assert.equal(plan.verdicts.find((v) => v.id === measuredId).calibration, undefined, 'le modèle mesuré garde sa mesure');
});

test('GitHub : limite atteinte dite clairement, réponses gardées en cache', async () => {
  const { github } = await import('../src/github.mjs');
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls += 1; return new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) } }); };
    await assert.rejects(github('/test/limite'), /Limite de l’API GitHub atteinte \(encore 10 min\).*data\/github\.token/);
    globalThis.fetch = async () => { calls += 1; return new Response(JSON.stringify({ ok: 1 }), { status: 200 }); };
    calls = 0;
    await github('/test/cache');
    await github('/test/cache');
    assert.equal(calls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('Radiance : une Radeon RDNA4 de 32 Go sous Linux, avec Podman', async () => {
  const { assess } = await import('../src/planner.mjs');
  const model = modelById('qwen3-8-27b-radiance');
  const r9700 = { ...named('AMD Radeon AI PRO R9700', 0, 31.8, 'amd'), diskFreeGiB: 500, os: { platform: 'linux' }, podman: '5.7.0' };
  const ok = assess(model, r9700);
  assert.deepEqual([ok.fit, ok.context], ['full', 131072]);
  assert.match(assess(model, { ...r9700, podman: null }).reasons.join(), /Podman/);
  assert.match(assess(model, named('NVIDIA GeForce RTX 3090', 8.6)).reasons.join(), /RDNA4/);
  // L'inverse : HyperQwen ne tourne pas sur la Radeon.
  assert.equal(assess(modelById('qwen3-8-27b-hyperqwen'), r9700).fit, 'no');
});

test('RDNA Boosts : proposé aux Radeon RDNA4 sous Linux, deux façons d’anticiper', async () => {
  const { alternates, engineSheet } = await import('../src/engines.mjs');
  const { gpuProfile } = await import('../src/levers.mjs');
  const { sandboxAvailable } = await import('../src/sandbox.mjs');
  const { llamaArgs } = await import('../src/engine.mjs');
  const { radeonVulkanEnv } = await import('../src/loading.mjs');
  const model = modelById('qwen3-8-27b-gguf-ud-q4-k-m');
  const r9700 = { ...named('AMD Radeon AI PRO R9700', 0, 32, 'amd'), os: { platform: 'linux' }, cpu: { physical: 8 } };
  const official = { context: 131072, backend: 'vulkan', kv: 'q8_0', batch: 1024, ubatch: 512, spec: { type: 'mtp', n: 3, pMin: 0 } };
  // Les correctifs de Harn posés sur le fork sont livrés avec Harn.
  for (const name of engineSheet('rdnaboosts').patches ?? []) {
    const text = await readFile(new URL(`../src/assets/rdnaboosts/${name}`, import.meta.url), 'utf8');
    assert.match(text, /^diff --git /m);
  }
  if (await sandboxAvailable()) {
    const found = await alternates(model, official, gpuProfile(r9700), r9700);
    const boosts = found.find((a) => a.id === 'rdnaboosts');
    assert.ok(boosts);
    // Avec un brouillon DFlash2 : DFlash2 n=4 et n=7, puis MTP 3 sur brouillon réduit.
    const [d4, d7, short] = boosts.arms('vulkan');
    assert.deepEqual([d4.spec, d7.spec.n, d4.backend, d4.fork], [{ type: 'dflash', n: 4 }, 7, 'hip', 'rdnaboosts']);
    assert.deepEqual([short.backend, short.kv, short.fork, short.spec.vocab], ['hip', 'f16', 'rdnaboosts', 98304]);
    // Le KV q8_0 réglé passe en f16 : le contexte rétrécit pour garder le même volume de KV.
    const per = model.kvBytesPerToken;
    if (per?.f16 && per.q8_0) assert.equal(short.context, Math.floor(131072 * per.q8_0 / per.f16 / 4096) * 4096);
    const dflashArgs = llamaArgs(model, { model: 'm.gguf', dflash: 'd.gguf' }, d4, r9700);
    assert.deepEqual(dflashArgs.slice(dflashArgs.indexOf('--spec-type'), dflashArgs.indexOf('--spec-type') + 8), ['--spec-type', 'draft-dflash', '--spec-draft-model', 'd.gguf', '--spec-draft-n-max', '4', '-ngld', '999']);
    // Sans brouillon DFlash2 : MTP 3 réduit et MTP adaptatif + n-gramme.
    const [, agent] = engineSheet('rdnaboosts').arms({ ...official, fork: 'rdnaboosts' }, { ...model, dflash: undefined });
    assert.equal(agent.spec.type, 'mtp-adaptive');
    // --spec-type n'apparaît qu'une fois : le fork additionne les valeurs et refuserait draft-mtp + adaptatif.
    const args = llamaArgs(model, { model: 'm.gguf' }, agent, r9700);
    assert.equal(args.filter((a) => a === '--spec-type').length, 1);
    assert.equal(args[args.indexOf('--spec-type') + 1], 'draft-mtp-adaptive,ngram-mod');
    assert.equal(args[args.indexOf('--spec-draft-mtp-vocab') + 1], '98304');
    assert.equal(llamaArgs(model, { model: 'm.gguf' }, short, r9700).at(llamaArgs(model, { model: 'm.gguf' }, short, r9700).indexOf('--spec-draft-mtp-vocab') + 1), '98304');
  }
  // Pas sur une NVIDIA, ni sous Windows.
  assert.ok(!(await alternates(model, official, gpuProfile(named('NVIDIA GeForce RTX 3090', 8.6)), { ...named('NVIDIA GeForce RTX 3090', 8.6), os: { platform: 'linux' } })).some((a) => a.id === 'rdnaboosts'));
  assert.ok(!(await alternates(model, official, gpuProfile(r9700), { ...r9700, os: { platform: 'win32' } })).some((a) => a.id === 'rdnaboosts'));
  // Vulkan sur Radeon : file graphique ; rien ailleurs.
  assert.deepEqual(radeonVulkanEnv({ backend: 'vulkan' }, r9700), { GGML_VK_ALLOW_GRAPHICS_QUEUE: '1' });
  assert.deepEqual(radeonVulkanEnv({ backend: 'hip' }, r9700), {});
  assert.deepEqual(radeonVulkanEnv({ backend: 'vulkan' }, named('NVIDIA GeForce RTX 3090', 8.6)), {});
});

test('Veille : la plus petite quantification qui garde assez de bits, pas la plus grosse qui tient', async () => {
  const { pickQuant } = await import('../src/watch.mjs');
  const ok = { fit: 'full', meetsContext: true, meetsSpeed: true };
  const option = (quant, gigabytes, verdict = ok) => ({ quant: { quant, bytes: gigabytes * 1e9 }, verdict });
  // SenseNova Loop 9B sur une 3090 : tout tient, BF16 était retenu (26 tok/s mesurés).
  const loop = [option('Q4_K_M', 5.82), option('Q5_K_M', 6.67), option('Q8_0', 9.8), option('BF16', 18.42)];
  assert.equal(pickQuant(loop, 9).quant.quant, 'Q4_K_M');
  // Sous 4,5 bits seulement : la plus grosse.
  assert.equal(pickQuant([option('Q2_K', 3.4), option('Q3_K_M', 4.4)], 9).quant.quant, 'Q3_K_M');
  // Le rang passe avant : un Q4_K_M qui déborde de la carte cède au Q3 qui tient.
  assert.equal(pickQuant([option('Q3_K_M', 4.4), option('Q4_K_M', 5.82, { ...ok, fit: 'partial' })], 9).quant.quant, 'Q3_K_M');
  // Petit modèle : 6 bits au moins.
  assert.equal(pickQuant([option('Q4_K_M', 2.5), option('Q6_K', 3.3), option('Q8_0', 4.3)], 4).quant.quant, 'Q6_K');
});
