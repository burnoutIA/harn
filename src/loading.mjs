import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { displayName, ownLauncher } from './catalog.mjs';
import { ENGINE_KEY_FILE, defaultTuning, engineKey, freePort, layersOf, llamaArgs, modelFiles, startEngine } from './engine.mjs';
import { engineSheet } from './engines.mjs';
import { sampleGpu } from './hardware.mjs';
import { DIRS, PORTS } from './paths.mjs';
import { assess, OBJECTIVE } from './planner.mjs';
import { PAITON_ASSETS, PAITON_IMAGES, RADIANCE_ASSETS, RADIANCE_IMAGE, RADIANCE_NEMOCHONK_ASSETS, engineEnv, installLlama, installedSidecar, listDevices, radianceRuntimeId } from './runtimes.mjs';
import { SANDBOX_INSTALL, sandboxReady, sandboxed } from './sandbox.mjs';
import { getState, update } from './state.mjs';
import { HEADROOM_MIN_MIB, headroomMinFor } from './tuner.mjs';

// Lancer un modèle : recette du moteur, réglage de départ, chargement avec la marge VRAM.
export const runtimeKind = (model, tuning) => (tuning?.fork ?? (model.engine === 'prism' ? 'prism' : 'llama'));
// Partagé avec la RAM, le préfill copie les poids restés côté hôte vers la carte à chaque
// micro-lot : des lots de 4096 les amortissent. Mistral Small 4 119B sur une 3090 : 190 tok/s
// en ubatch 512, 470 en 4096, génération inchangée (--fit reprend la VRAM sur le cache d'experts).
const sharedLayers = { layers: 'auto', fitTargetMiB: HEADROOM_MIN_MIB + 256, batch: 4096, ubatch: 4096 };
// Le réglage de départ d'un modèle : contexte et type de KV viennent de l'objectif
// (100k-150k), le reste des a priori de la carte.
// HyperQwen à 131k, KV int8 (pthfa). MTP tient même quand le bureau prend ~1 Go de la carte ;
// DFlash2 demande la carte libre (bureau sur la puce intégrée) mais génère plus vite jusqu'à ~50k
// (3090 : code +49 %, français +19 %), MTP restant devant de ~10 % vers 130k. Le banc tranche.
// KVarN (CTX=huge) tient aussi, mais génère trois fois moins vite à 130k : écarté.
export const HYPERQWEN_ARMS = {
  mtp: { context: 131072, spec: 'mtp', ctx: 'long', hyperqwenArm: 'MTP · KV int8 · 128k' },
  dflash2: { context: 131072, spec: 'dflash2', ctx: 'long', hyperqwenArm: 'DFlash2 · KV int8 · 128k' },
};
// Radiance : un seul réglage, celui du banc sur la R9700 (DFlash2 K7, vision, 128k, cache KV de 6 Gio).
export const RADIANCE_TUNING = { context: 131072, kvBytes: 6 * 2 ** 30, radianceArm: 'DFlash2 K7 · vision · 128k' };
// Paiton : les réglages de sortie de l'image (préremplissage rapide, brouillon DFlash, KV fp8), la vision
// en plus. 262k par requête en 4 bits ; vLLM partage son cache KV (~560k tokens) entre les requêtes.
export const PAITON_TUNING = { context: 262144, vision: true, paitonArm: '4 bits · DFlash · vision · 262k' };
// Le moteur sur mesure d'Inkling (ink2) : 131k en KV f16 ; le banc essaie aussi son drafter (spec).
export const INK2_ARMS = {
  plain: { context: 131072, kv: 'f16', spec: false, ink2Arm: '128k · KV f16 · moteur sur mesure' },
  drafter: { context: 131072, kv: 'f16', spec: true, ink2Arm: '128k · KV f16 · drafter MTP · moteur sur mesure' },
};
// Strata pour Inkling (strata-inkling, packs .strata) : sans brouillon ou avec DSpark (embarqué
// dans le pack, blocs adaptatifs). R9700 : sans brouillon gagne partout ; 3090 : DSpark en code.
export const STRATA_INKLING_ARMS = {
  plain: { context: 131072, drafting: 'off', strataInklingArm: '128k · sans brouillon · Strata' },
  dspark: { context: 131072, drafting: 'dspark', strataInklingArm: '128k · DSpark · Strata' },
};
// Radiance natif (radiance-native), Inkling 2 Mini : le brouillon DFlash2 du conteneur (sept tokens, fenêtre
// adaptative), ou sans brouillon. 150k par conversation (choix de l'utilisateur, 2026-11-26), quatre
// conversations, cache KV int8. (DSpark, servi par la PR Tangenius/radiance#1, ne l'est plus par la 2.5.0.)
export const RADIANCE_NATIVE_ARMS = {
  dflash2: { context: 153600, drafting: 'dflash2', radianceNativeArm: '150k · DFlash2 adaptatif · Radiance' },
  plain: { context: 153600, drafting: 'off', radianceNativeArm: '150k · sans brouillon · Radiance' },
};
// Qwen4-35B-A3B (conteneur IQ4R-V4 + DFlash2 de davetha) : 200k par conversation, quatre conversations
// (28,6 Gio sur une R9700). Les deux façons de brouillonner du run.sh de Spizzerp :
// - copies : DFlash2 à son bloc de 8 sous une fenêtre de 16, et la recherche de copies dans la conversation
//   quand le brouillon est d'accord sur le premier token (correctifs 0004-0006) : modifications de fichiers
//   625 contre 458 tok/s, retravail derrière 29k de code 582 contre 332 ;
// - DFlash2 adaptatif seul : ~2 % de mieux sur du code neuf (373 contre 365, température 0).
export const RADIANCE_QWEN4_ARMS = {
  copies: { context: 200000, drafting: 'dflash2-copies', radianceNativeArm: '200k · DFlash2 + copies · Radiance' },
  dflash2: { context: 200000, drafting: 'dflash2', radianceNativeArm: '200k · DFlash2 adaptatif · Radiance' },
};
// NemoChonk (experts partagés avec la RAM) : le seul réglage gardé des essais du 2026-12-18. MTP 3, le cache
// KV int8 et les experts fixés d'office (expert-pin-top) allaient moins vite. Une conversation à la fois :
// la place va aux experts.
export const RADIANCE_NEMOCHONK_ARMS = {
  mtp: { context: 131072, drafting: 'mtp2', seqs: 1, radianceNativeArm: '128k · MTP 2 · tronc 8 bits · Radiance' },
};
// Muse Glimmer 1.5 (dense, 30B) : 200k, quatre conversations, 15 tokens de brouillon DFlash2 vérifiés en bloc
// (mêmes probabilités, plus de tokens gardés). Sept tokens, une fenêtre adaptative ou la recherche de copies
// allaient moins vite chez Spizzerp ; sans brouillon, 35 tok/s.
export const RADIANCE_GLIMMER_ARMS = {
  dflash2: { context: 200000, drafting: 'dflash2-block', radianceNativeArm: '200k · DFlash2 15 · Radiance' },
};
// Les réglages d'une fiche Radiance : ceux d'Inkling par défaut.
export const radianceArmsOf = (model) => ({ qwen4: RADIANCE_QWEN4_ARMS, nemochonk: RADIANCE_NEMOCHONK_ARMS, glimmer: RADIANCE_GLIMMER_ARMS }[model.radianceArms] ?? RADIANCE_NATIVE_ARMS);
// Les lignes YAML de chaque façon de brouillonner.
const RADIANCE_DRAFTING = {
  off: ['    num-speculative-tokens: 0'],
  mtp2: ['    num-speculative-tokens: 2'],
  dspark: ['    num-speculative-tokens: 7', '    draft-window: adaptive'],
  dflash2: ['    draft-window: adaptive'],
  'dflash2-block': ['    num-speculative-tokens: 15', '    draft-verify: block'],
  'dflash2-copies': ['    num-speculative-tokens: 15', '    draft-window: adaptive', '    draft-short-from: 1', '    draft-hybrid: on', '    draft-hybrid-agree: 1', '    checkpoint-draft-window: true'],
};
// Le moteur sur mesure de LFM3 : un seul réglage, 131k en KV f16 (5,8 Gio sur la carte).
export const LFM3_TUNING = { context: 131072, kv: 'f16', lfm3Arm: '128k · KV f16 · moteur sur mesure' };
// Les fiches du moteur du Gemma Challenge : un seul réglage chacune.
export const GEMMA_CHALLENGE_TUNING = {
  submission: { context: 4096, challengeArm: 'Soumission gemma-slayer · 4k' },
  qat: { context: 131072, challengeArm: 'QAT W4A16 · MTP K7 · 128k' },
};
// Sans perte : ni lm_head élagué, ni fenêtre réduite, ni bake amputé, ni glouton imposé. Le reste du
// manifeste (boucle MTP en un graphe CUDA, split-KV, échauffement, chemins rapides) est gardé.
const QAT_DROPPED = ['LM_HEAD_PRUNE', 'LM_HEAD_PRUNE_REQUIRE', 'LM_HEAD_PRUNE_DST', 'LM_HEAD_KEEPSET_BUCKET', 'PCK04_KEEPSET', 'HF_OVERRIDES', 'SLIDING_WINDOW',
  'WEIGHTS_BUCKET', 'DRAFTER_BUCKET', 'DRAFTER_SHA256', 'OVERRIDE_GENERATION_CONFIG', 'PRECACHE_DATASET'];
// serve.py n'a pas d'argument libre : ses arguments de vLLM reçoivent les parseurs au moment où il
// les passe à execvpe, sans modifier son code.
const withArgs = (extra) => `import os, serve; _exec = os.execvpe; os.execvpe = lambda f, a, e: _exec(f, a + ${JSON.stringify(extra)}, e); serve.main()`;
// Le serveur de Radiance lit une configuration YAML, écrite ici à chaque lancement pour ce modèle et
// ce réglage. Sa clé : RADIANCE_API_KEY, que la configuration nomme (api-key-env) sans la contenir.
// L'échantillonnage de la fiche devient le défaut des requêtes qui n'en donnent pas.
function radianceNativeRecipe(model, tuning, state) {
  const runtime = state.runtimes[radianceRuntimeId(model)];
  if (!runtime) throw new Error('Radiance n’est pas installé');
  // Une version à part (radianceBuild) tourne dans la bulle ; NemoChonk partage en plus ses experts avec la RAM.
  const isolated = Boolean(model.radianceBuild);
  const tiered = model.radianceBuild === 'nemochonk';
  const endpoint = `http://127.0.0.1:${PORTS.radianceNative}`;
  const arm = { ...Object.values(radianceArmsOf(model))[0], ...tuning };
  const file = state.models[model.id]?.paths?.[model.files[0].name] ?? path.join(DIRS.models, model.id, model.files[0].name);
  const s = model.sampling;
  // Place bornée (combo) : ce que la carte a de libre au lancement, moins la part du modèle, reste libre.
  const capped = Boolean(arm.cardMiB && arm.freeMiB);
  const yaml = [
    `# Écrit par Harn pour ${model.id} (${arm.radianceNativeArm}).`,
    'server:', '  host: "127.0.0.1"', `  port: ${PORTS.radianceNative}`, '  api-key-env: RADIANCE_API_KEY',
    // Muse Glimmer : toutes les bibliothèques compilées (le tirage de son brouillon est dans spechub), comme aux mesures.
    ...(model.radianceBuild === 'glimmer' ? [] : ['  kernels: libr4d']),
    'memory:', `  gpu-headroom-mib: ${tiered ? 768 : capped ? Math.max(HEADROOM_MIN_MIB, Math.floor(arm.freeMiB - arm.cardMiB)) : HEADROOM_MIN_MIB}`,
    'models:', `  ${model.id}:`, `    model: ${JSON.stringify(file)}`, '    tp: 1', `    kv-cache-dtype: ${tiered ? 'bf16' : 'i8'}`, `    max-model-len: ${arm.context}`, `    max-num-seqs: ${arm.seqs ?? 4}`,
    ...(RADIANCE_DRAFTING[arm.drafting] ?? RADIANCE_DRAFTING.off),
    ...(capped ? ['    placement: expert_tiered', '    host-pool-mib: 14000'] : []),
    // Les experts les plus sollicités en code commencent sur la carte (experts-code.json, mesuré sur
    // 8 574 tokens), les autres en RAM épinglée ; le moteur les échange ensuite selon l'usage.
    ...(tiered ? [`    weight-sidecar: ${JSON.stringify(installedSidecar(runtime, file))}`, '    placement: expert_tiered', '    host-pool-mib: 43000',
      `    expert-profile: ${JSON.stringify(path.join(RADIANCE_NEMOCHONK_ASSETS, 'experts-code.json'))}`, '    vision-tower-placement: ram',
      '    max-num-batched-tokens: 4096', '    checkpoint-interval: 4096', '    prefix-cache-mib: 1024'] : []),
    `    temp: ${s.temperature}`, `    top-p: ${s.top_p}`, `    top-k: ${s.top_k}`, `    min-p: ${s.min_p}`, '',
  ].join('\n');
  const configFile = path.join(runtime.dir, 'configs', `${model.id}-${arm.drafting}.yaml`);
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, yaml);
  const recipe = {
    modelId: model.id,
    label: displayName(model),
    command: runtime.exe,
    args: ['--config', configFile],
    cwd: runtime.dir,
    // Les lancements enchaînés (PR #1500) coûtent 2 % sur une seule carte.
    env: { RADIANCE_HOME: runtime.home, RADIANCE_API_KEY: engineKey(), ...(model.radianceBuild === 'glimmer' ? { RADIANCE_AQL_CHAIN: '0' } : {}) },
    endpoint,
    health: `${endpoint}/health`,
    context: arm.context,
    seqs: arm.seqs ?? 4,
  };
  if (!isolated) return recipe;
  // Code de PR et de correctifs que personne n'a relus : dans la bulle, sans réseau. Il ne voit que son moteur,
  // ROCm et ses poids. cwd : le dossier du modèle, pour que l'absence de son disque soit dite (startEngine).
  if (!sandboxReady()) throw new Error(`${displayName(model)} doit tourner isolé, et bubblewrap ne répond plus : ${SANDBOX_INSTALL}`);
  const socketDir = path.join(runtime.dir, 'run');
  mkdirSync(socketDir, { recursive: true });
  const socket = path.join(socketDir, 'engine.sock');
  const box = sandboxed('/bin/bash', [path.join(RADIANCE_NEMOCHONK_ASSETS, 'serve.sh'), socket, String(PORTS.radianceNative), recipe.command, ...recipe.args],
    { readable: [runtime.dir, runtime.rocm, RADIANCE_NEMOCHONK_ASSETS, file, ...(tiered ? [installedSidecar(runtime, file)] : []), configFile], writable: [socketDir], gpu: true, cwd: socketDir });
  return { ...recipe, ...box, cwd: path.dirname(file), socket, env: { ...recipe.env, LD_LIBRARY_PATH: path.join(runtime.rocm, 'lib') } };
}
function challengeRecipe(model, runtime) {
  const stack = model.challengeStack === 'qat' ? runtime?.qat : (runtime?.submissionStack ?? (runtime?.model && { model: runtime.model, drafter: runtime.drafter }));
  if (!stack) throw new Error('Ce modèle du Gemma Challenge n’est pas installé');
  const endpoint = `http://127.0.0.1:${PORTS.gemmaChallenge}`;
  const manifest = JSON.parse(readFileSync(path.join(runtime.submission, 'manifest.json'), 'utf8'));
  let env;
  let args = ['serve.py'];
  if (model.challengeStack === 'qat') {
    env = Object.fromEntries(Object.entries(manifest.env).filter(([key]) => !QAT_DROPPED.includes(key)));
    Object.assign(env, {
      SPECULATIVE_CONFIG: JSON.stringify({ method: 'mtp', model: stack.drafter, num_speculative_tokens: 7 }),
      MAX_MODEL_LEN: String(GEMMA_CHALLENGE_TUNING.qat.context),
      // 2048 plutôt que 512 : lecture des longs prompts +11 % (3 284 tok/s à 92k), génération égale.
      MAX_NUM_BATCHED_TOKENS: '2048',
      // L'échantillonnage du modèle (generation_config.json), pas le glouton du challenge.
      GENERATION_CONFIG: 'auto',
      // Le partage de KV commence à la couche 24 sur les 42 couches : ses sources sont 22 et 23.
      FA_SLIDING_EXCLUDE: '22,23',
    });
    args = ['-c', withArgs(['--enable-auto-tool-choice', '--tool-call-parser', 'gemma4', '--reasoning-parser', 'gemma4'])];
  } else {
    // L'environnement du manifeste, ses chemins /tmp (ceux du job HF) ramenés dans runtime/.
    const local = { '/tmp/qat-assistant': stack.drafter, '/tmp/osoi5-12k-baked': stack.model, '/tmp/osoi5-v0-baked': stack.model };
    env = Object.fromEntries(Object.entries(manifest.env).map(([key, value]) => [key, Object.entries(local).reduce((text, [from, to]) => text.replaceAll(from, to), value)]));
    Object.assign(env, { LM_HEAD_PRUNE_DST: stack.model, PCK04_KEEPSET: path.join(stack.model, 'pck04_keepset.json') });
  }
  // tcmalloc (allocateur côté processeur) n'est pas toujours installé : serve.py s'en passe.
  if (!existsSync(env.LD_PRELOAD ?? '')) delete env.LD_PRELOAD;
  return {
    modelId: model.id,
    label: displayName(model),
    command: path.join(runtime.dir, 'venv', 'bin', 'python'),
    args,
    cwd: runtime.submission,
    env: {
      ...env,
      LOCAL_MODEL_DIR: stack.model,
      PLE_FOLD_TARGET_MODEL: stack.model,
      LOCAL_DRAFTER_DIR: stack.drafter,
      // Le venv du banc du job HF n'existe pas ici.
      PATCH_BENCH_JINJA2: '0',
      HOST: '127.0.0.1',
      PORT: String(PORTS.gemmaChallenge),
      SERVED_MODEL_NAME: model.id,
      VLLM_API_KEY: engineKey(),
      VLLM_NO_USAGE_STATS: '1',
      DO_NOT_TRACK: '1',
      HF_HUB_OFFLINE: '1',
      // serve.py appelle sys.executable et hf, vLLM compile avec ninja : ceux du venv.
      PATH: `${path.join(runtime.dir, 'venv', 'bin')}${path.delimiter}${process.env.PATH}`,
    },
    endpoint,
    // /health répond dès le démarrage ; /v1/models attend la fin de l'échauffement de la soumission.
    health: `${endpoint}/v1/models`,
  };
}
// Une variante d'un modèle réglé par son moteur (catalog.mjs, selfTuned) : kv et layers ne servent
// qu'au repli de loadWithHeadroom, qui ne raccourcit alors que le contexte.
export function selfArmTuning(model, arm, context) {
  // Le backend de la compilation (buildEngine : cuda + version majeure de nvcc).
  const nvcc = Number.parseInt(getState().hardware?.buildTools?.nvcc, 10);
  return { context, fork: model.engineOnly, ...(nvcc ? { backend: `cuda${nvcc}` } : {}), selfArm: arm, selfArmLabel: model.selfTuned.arms[arm].label, kv: 'sjkvarn4', layers: 'all' };
}
export function startingTuning(model, hardware) {
  if (model.engine === 'hyperqwen') return HYPERQWEN_ARMS.mtp;
  if (model.engine === 'radiance') return RADIANCE_TUNING;
  if (model.engine === 'paiton') return PAITON_TUNING;
  if (model.engine === 'ink2') return INK2_ARMS.plain;
  if (model.engine === 'lfm3') return LFM3_TUNING;
  if (model.engine === 'strata-inkling') return STRATA_INKLING_ARMS.plain;
  if (model.engine === 'radiance-native') return Object.values(radianceArmsOf(model))[0];
  if (model.engine === 'gemma-challenge') return GEMMA_CHALLENGE_TUNING[model.challengeStack];
  if (model.selfTuned) return selfArmTuning(model, Object.keys(model.selfTuned.arms)[0], assess(model, hardware).context);
  const verdict = assess(model, hardware);
  const tuning = defaultTuning(model, verdict.context, hardware, verdict.kv === 'int8' ? 'q8_0' : verdict.kv);
  // Partagé avec la RAM : --fit remplit la carte jusqu'à sa cible ; on la met au-dessus de la marge
  // exigée, sinon le contrôle de marge raccourcirait le contexte sans rien gagner.
  if (verdict.fit === 'partial') Object.assign(tuning, sharedLayers);
  return tuning;
}
// Strata répond sous le `model_name` de sa config (« swift-1.5-iq3_xxs ») : on y met l'identifiant
// Harn, comme l'alias de llama-server, pour que les clients retrouvent le nom qu'ils ont demandé.
// Refait à chaque lancement : l'installeur Strata peut régénérer la config.
function nameStrataConfig(file, modelId) {
  const config = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (config.model_name === modelId) return;
  writeFileSync(file, JSON.stringify({ ...config, model_name: modelId }, null, 2));
}
// Vulkan sur Radeon (RADV) : soumettre aussi sur la file graphique raccourcit chaque pas MTP de
// ~5 % (R9700, Qwen3.8-27B : 45,7 → 43,7 ms en code, 50,1 → 48,1 ms vers 32k), sans rien coûter
// à la lecture des prompts.
export const radeonVulkanEnv = (runtime, hardware) => (runtime?.backend === 'vulkan' && hardware?.primary?.vendor === 'amd' ? { GGML_VK_ALLOW_GRAPHICS_QUEUE: '1' } : {});
export function recipeFor(model, tuning, { port = PORTS.engine } = {}) {
  const state = getState();
  if (model.engine === 'strata') {
    const runtime = state.runtimes[`strata-${model.strataModel}`];
    nameStrataConfig(path.join(runtime.dir, tuning.strataConfig ?? runtime.config), model.id);
    return {
      modelId: model.id,
      label: displayName(model),
      command: runtime.python,
      args: ['serve/server.py', '--engine', 'strata', '--config', tuning.strataConfig ?? runtime.config, '--port', String(PORTS.strata)],
      cwd: runtime.dir,
      endpoint: `http://127.0.0.1:${PORTS.strata}`,
      health: `http://127.0.0.1:${PORTS.strata}/v1/models`,
    };
  }
  if (model.engine === 'hyperqwen') {
    const runtime = state.runtimes.hyperqwen;
    if (!runtime) throw new Error('HyperQwen n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.hyperqwen}`;
    return {
      modelId: model.id,
      label: displayName(model),
      command: 'bash',
      args: ['single-user/start_qwen.sh'],
      cwd: runtime.dir,
      // Avec une clé, le lanceur écouterait sur toutes les interfaces : HOST le garde en local.
      // Le nom servi est l'identifiant Harn, comme l'alias de llama-server ; la dernière
      // occurrence de --served-model-name l'emporte sur celle du lanceur.
      // La variante française ne change que le brouillon MTP ; DFlash2 a son propre drafter et
      // sert le modèle de base, que le lanceur choisit seul quand MODEL n'est pas donné.
      env: {
        ...((tuning.spec ?? 'mtp') === 'mtp' ? { MODEL: runtime.model } : {}),
        SPEC: tuning.spec ?? 'mtp',
        CTX: tuning.ctx ?? 'long',
        MAX_LEN: String(tuning.context ?? 131072),
        PORT: String(PORTS.hyperqwen),
        HOST: '127.0.0.1',
        VLLM_API_KEY: engineKey(),
        EXTRA_ARGS: `--served-model-name ${model.id}`,
      },
      endpoint,
      // /health ne demande pas de clé, et ne répond qu'une fois le moteur prêt.
      health: `${endpoint}/health`,
    };
  }
  if (model.engine === 'radiance') {
    const runtime = state.runtimes.radiance;
    if (!runtime) throw new Error('Radiance n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.radiance}`;
    return {
      modelId: model.id,
      label: displayName(model),
      command: 'bash',
      args: [path.join(RADIANCE_ASSETS, 'serve.sh')],
      cwd: runtime.dir,
      // Le port n'est publié que sur 127.0.0.1 ; la clé reste exigée comme pour les autres moteurs.
      env: {
        RADIANCE_DIR: runtime.dir,
        IMAGE: runtime.image ?? RADIANCE_IMAGE,
        PORT: String(PORTS.radiance),
        SERVED: model.id,
        CTX: String(tuning.context ?? RADIANCE_TUNING.context),
        KV_BYTES: String(tuning.kvBytes ?? RADIANCE_TUNING.kvBytes),
        VLLM_API_KEY: engineKey(),
      },
      endpoint,
      health: `${endpoint}/health`,
    };
  }
  if (model.engine === 'paiton') {
    const runtime = state.runtimes.paiton;
    if (!runtime) throw new Error('Paiton n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.paiton}`;
    const arm = { ...PAITON_TUNING, ...tuning };
    return {
      modelId: model.id,
      label: displayName(model),
      command: 'bash',
      args: [path.join(PAITON_ASSETS, 'serve.sh')],
      cwd: path.join(DIRS.models, model.id),
      // Le port n'est publié que sur 127.0.0.1 ; la clé reste exigée comme pour les autres moteurs.
      env: {
        IMAGE: runtime.image ?? PAITON_IMAGES[model.paitonImage].image,
        PORT: String(PORTS.paiton),
        SERVED: model.id,
        CACHE_DIR: path.join(DIRS.models, model.id),
        WEIGHTS: model.paitonWeights,
        CTX: String(arm.context),
        VISION: arm.vision ? '1' : '0',
        VLLM_API_KEY: engineKey(),
      },
      endpoint,
      // /health répond dès que vLLM écoute, avant la mise en route de l'image (1 à 8 requêtes à la
      // fois) : prêt seulement une fois sa ligne écrite.
      health: `${endpoint}/health`,
      readyLine: /Paiton [^\n]*: ready on port/,
      context: arm.context,
    };
  }
  if (model.engine === 'ink2') {
    // La façade OpenAI (outils/serveur.py) lance strata-ink2 --serve et parle avec lui par ses
    // entrée et sortie ; /health ne répond qu'une fois le moteur chargé. Code relu, figé à un
    // commit de burnoutIA/moteurs, compilé dans la bulle : il tourne ensuite hors d'elle, comme
    // Radiance, parce que la façade écoute sur un port local.
    const runtime = state.runtimes.ink2;
    if (!runtime) throw new Error('Le moteur sur mesure d’Inkling n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.ink2}`;
    const arm = { ...INK2_ARMS.plain, ...tuning };
    // La vision : l'encodeur compilé avec le moteur et le mmproj de la fiche. Un moteur installé
    // avant la vision n'a pas d'encodeur : la façade lit alors le texte seul (une image : 400).
    const mmproj = modelFiles(model.id).mmproj;
    const vision = runtime.vision && mmproj ? ['--vision', runtime.vision, '--mmproj', mmproj, ...(runtime.visionCpu ? ['--image-max-tokens', '1024'] : [])] : [];
    return {
      modelId: model.id,
      label: displayName(model),
      command: runtime.python,
      args: ['-I', runtime.server, '--model', path.join(DIRS.models, model.id), '--engine', runtime.engine,
        '--host', '127.0.0.1', '--port', String(PORTS.ink2), '--ctx', String(arm.context), '--kv', arm.kv,
        ...(arm.spec ? ['--spec'] : []), ...vision, '--api-key-file', ENGINE_KEY_FILE, '--alias', model.id],
      cwd: runtime.dir,
      endpoint,
      health: `${endpoint}/health`,
      context: arm.context,
    };
  }
  if (model.engine === 'lfm3') {
    // La façade OpenAI (outils/serveur.py) lance lfm3-engine --serve, comme celle d'Inkling ; /health
    // ne répond qu'une fois le moteur chargé et échauffé.
    const runtime = state.runtimes.lfm3;
    if (!runtime) throw new Error('Le moteur sur mesure de LFM3 n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.lfm3}`;
    const arm = { ...LFM3_TUNING, ...tuning };
    const dir = path.join(DIRS.models, model.id);
    const gguf = state.models[model.id]?.paths?.[model.files[0].name] ?? path.join(dir, model.files[0].name);
    return {
      modelId: model.id,
      label: displayName(model),
      command: runtime.python,
      args: ['-I', runtime.server, '--model', dir, '--engine', runtime.engine, '--gguf', gguf,
        '--host', '127.0.0.1', '--port', String(PORTS.lfm3), '--ctx', String(arm.context), '--api-key-file', ENGINE_KEY_FILE, '--alias', model.id],
      cwd: runtime.dir,
      endpoint,
      health: `${endpoint}/health`,
      context: arm.context,
    };
  }
  if (model.engine === 'strata-inkling') {
    // Le serveur de Strata (server.py) lance strata-inkling d'après une config JSON, écrite ici à
    // chaque lancement pour ce modèle et ce réglage. Sa clé : STRATA_API_KEY, hors de la ligne de
    // commande. --offline : ni image à aller chercher par URL, ni outils MCP.
    const runtime = state.runtimes['strata-inkling'];
    if (!runtime) throw new Error('Strata pour Inkling n’est pas installé');
    const endpoint = `http://127.0.0.1:${PORTS.strataInkling}`;
    const arm = { ...STRATA_INKLING_ARMS.plain, ...tuning };
    const file = (name) => state.models[model.id]?.paths?.[name] ?? path.join(DIRS.models, model.id, name);
    const args = ['--native', file(model.strataFile), '--max-context', String(arm.context),
      ...(arm.drafting === 'off' ? ['--draft', 'off'] : []), ...(model.strataVision ? ['--vision', file(model.strataVision)] : [])];
    const config = { exe: runtime.engine, args, cwd: runtime.dir, tokenizer: path.join(runtime.dir, 'tokenizer'), model_name: model.id, arch: 'inkling2_loop',
      log: path.join(DIRS.logs, `strata-${model.id}.log`), lib_dirs: runtime.libDirs ?? [], host: '127.0.0.1', port: PORTS.strataInkling,
      drafting: arm.drafting, parallel: 1, open_browser: false, ...(runtime.backend === 'hip' ? { backend: 'hip' } : {}) };
    const configFile = path.join(runtime.dir, 'configs', `${model.id}-${arm.drafting}.json`);
    mkdirSync(path.dirname(configFile), { recursive: true });
    writeFileSync(configFile, JSON.stringify(config, null, 1));
    return {
      modelId: model.id,
      label: displayName(model),
      command: runtime.python,
      args: ['-I', runtime.server, '--engine', 'strata', '--config', configFile, '--port', String(PORTS.strataInkling), '--offline'],
      cwd: runtime.dir,
      env: { STRATA_API_KEY: engineKey() },
      endpoint,
      health: `${endpoint}/v1/models`,
      context: arm.context,
    };
  }
  if (model.engine === 'radiance-native') return radianceNativeRecipe(model, tuning, state);
  if (model.engine === 'gemma-challenge') return challengeRecipe(model, state.runtimes['gemma-challenge']);
  const runtime = state.runtimes[`${runtimeKind(model, tuning)}-${tuning.backend}`];
  if (!runtime) throw new Error(`Moteur ${runtimeKind(model, tuning)} ${tuning.backend} non installé`);
  const files = modelFiles(model.id);
  const serverArgs = llamaArgs(model, files, tuning, state.hardware);
  serverArgs[serverArgs.indexOf('--port') + 1] = String(port);
  const recipe = {
    modelId: model.id,
    label: displayName(model),
    command: runtime.serverPath,
    args: [...(runtime.serverArgs ?? []), ...serverArgs, ...deviceArgs(runtime.devices, state.hardware, { draft: ['dflash', 'dspark'].includes(tuning.spec?.type) })],
    cwd: runtime.dir,
    env: { ...engineEnv(runtime.dir, runtime.libs), ...radeonVulkanEnv(runtime, state.hardware), ...(engineSheet(tuning.fork)?.env ?? {}) },
    endpoint: `http://127.0.0.1:${port}`,
    health: `http://127.0.0.1:${port}/health`,
    slots: tuning.slots ?? 1,
    context: tuning.context ?? null,
  };
  // Moteur ajouté avec l'accord de l'utilisateur (PR, fork) : il tourne dans la bulle, sans
  // réseau, et ne voit que ses fichiers, ceux du modèle et la clé du moteur (sandbox.mjs).
  if (!engineSheet(tuning.fork)?.isolated) return recipe;
  if (!sandboxReady()) throw new Error(`${engineSheet(tuning.fork).label} doit tourner isolé, et bubblewrap ne répond plus : ${SANDBOX_INSTALL}`);
  const socketDir = path.join(DIRS.runtime, tuning.fork, 'run');
  mkdirSync(socketDir, { recursive: true });
  const socket = path.join(socketDir, `engine-${port}.sock`);
  const args = [...recipe.args];
  args[args.indexOf('--host') + 1] = socket;
  // Tous les fichiers du modèle (un GGUF découpé en parties compris), là où ils sont vraiment ;
  // seulement ceux présents (un brouillon DFlash pas encore téléchargé n'existe pas).
  const where = (name) => state.models[model.id]?.paths?.[name] ?? path.join(DIRS.models, model.id, name);
  const modelPaths = [...model.files.map((f) => where(f.name)), ...Object.values(files)].filter((file) => file && existsSync(file));
  const box = sandboxed(runtime.serverPath, args, {
    readable: [runtime.dir, ...(runtime.libs ?? []), ENGINE_KEY_FILE, ...modelPaths],
    writable: [socketDir],
    gpu: true,
    cwd: runtime.dir,
  });
  return { ...recipe, ...box, socket };
}
export const freeVram = async () => (['nvidia', 'amd'].includes(getState().hardware?.primary?.vendor) ? (await sampleGpu())?.freeMiB ?? null : null);
// Charger, puis vérifier la marge VRAM. C'est le levier ×21 du poste de référence : sous
// ~1,5 Gio libre, le préfill retombe sur la mémoire hôte sans la moindre erreur. Pour retrouver
// la marge on cède dans l'ordre de l'objectif : contexte par paliers jusqu'à 100k, puis KV q4_0,
// puis seulement sous 100k, par paliers jusqu'au plancher de 32k. En dernier recours, le partage
// avec le processeur (--fit) : plus lent, mais le modèle tourne.
function smaller(tuning) {
  if (tuning.context - 16384 >= OBJECTIVE.minContext) return { ...tuning, context: tuning.context - 16384 };
  // Réglé par son moteur : seul le contexte peut céder (le KV et le placement sont les siens).
  if (tuning.selfArm) return { ...tuning, context: Math.max(OBJECTIVE.floorContext, tuning.context - 16384), layers: tuning.context - 16384 <= OBJECTIVE.floorContext ? 'auto' : 'all' };
  if (tuning.kv !== 'q4_0') return { ...tuning, kv: 'q4_0', kvV: undefined };
  if (tuning.context > OBJECTIVE.floorContext) return { ...tuning, context: Math.max(OBJECTIVE.floorContext, tuning.context - 16384) };
  return { ...tuning, ...sharedLayers };
}
// Plus rien à céder : plancher de contexte atteint et couches déjà partagées.
const exhausted = (tuning) => tuning.context <= OBJECTIVE.floorContext && layersOf(tuning) === 'auto';
// Chaque chargement d'un modèle prend un numéro : relancé entre-temps (autre réglage), l'ancien
// abandonne au lieu de réessayer. Deux modèles différents, eux, se chargent l'un après l'autre
// (placement.mjs) sans s'annuler.
const loadTickets = new Map();
const superseded = () => new Error('Chargement remplacé par un autre chargement de ce modèle');
// Le port d'un moteur llama.cpp : l'habituel s'il est libre, sinon un autre (plusieurs modèles
// chargés ensemble). Un modèle rechargé garde le sien.
export async function portFor(modelId) {
  const engines = getState().engines ?? {};
  const used = new Set(Object.entries(engines).filter(([id]) => id !== modelId).map(([, e]) => Number(new URL(e.endpoint ?? 'http://x:0').port)));
  const own = Number(new URL(engines[modelId]?.endpoint ?? 'http://x:0').port);
  if (own && !used.has(own)) return own;
  if (!used.has(PORTS.engine)) return PORTS.engine;
  let port;
  do port = await freePort(); while (used.has(port));
  return port;
}
// La carte retenue par Harn, désignée au moteur quand il en voit plusieurs : la puce intégrée
// d'un Ryzen apparaît en Vulkan comme en HIP, avec la RAM pour mémoire. llama.cpp l'écarte
// aujourd'hui de lui-même ; on ne dépend pas de ce choix. Rien si le nom n'est pas reconnu.
// Un brouillon chargé à part (DFlash2) se voit désigner la même carte.
// Une puce intégrée telle que les moteurs la nomment (Vulkan : nom du processeur ou du cœur
// graphique ; HIP : « AMD Radeon Graphics », gfx1036…) : jamais désignée, même si son nom croise
// celui de la carte.
export const INTEGRATED_DEVICE = /\bProcessor\b|\bRyzen\b|RAPHAEL|MENDOCINO|PHOENIX|STRIX|\bAMD Radeon(\(TM\))? Graphics\b|gfx10(3[5-6])|gfx11(0[3-4]|5[0-1])|Intel.*(UHD|Iris|Arc\(TM\) Graphics)/i;
export function deviceArgs(devices, hardware, { draft = false } = {}) {
  const name = hardware?.primary?.name?.replace(/^(NVIDIA|AMD)\s+/i, '');
  if (!devices || devices.length < 2) return [];
  const discrete = devices.filter((device) => !INTEGRATED_DEVICE.test(device.name));
  // Carte principale non nommée : la seule carte dédiée que voit le moteur, s'il n'y en a qu'une.
  const matching = name ? discrete.filter((device) => device.name.includes(name)) : discrete;
  if (matching.length !== 1) return [];
  return ['--device', matching[0].id, ...(draft ? ['--device-draft', matching[0].id] : [])];
}

// alone : la carte pour ce modèle seul (banc, premier démarrage) ; sinon il rejoint ceux déjà
// chargés, à qui placement.mjs a fait la place.
export async function loadWithHeadroom(model, tuning, { alone = true, freeMore = null } = {}) {
  const ticket = (loadTickets.get(model.id) ?? 0) + 1;
  loadTickets.set(model.id, ticket);
  const current_ = () => loadTickets.get(model.id);
  let current = { ...tuning };
  // Le build publié pour ce backend manque encore (nouvelle carte : Vulkan après CUDA) : on le
  // télécharge plutôt que d'échouer. Les forks compilés, eux, passent par leur fiche moteur.
  const kind = runtimeKind(model, current);
  if (!ownLauncher(model) && current.backend && ['llama', 'prism'].includes(kind) && !getState().runtimes[`${kind}-${current.backend}`]) await installLlama(kind, current.backend);
  // Cartes relevées à chaque chargement : la numérotation Vulkan change d'un démarrage à l'autre
  // (puce intégrée en Vulkan0 un jour, en Vulkan1 le lendemain). Une liste gardée d'un ancien
  // démarrage envoyait le modèle sur la puce intégrée : 20 tok/s au lieu de 450.
  const runtimeId = `${kind}-${current.backend}`;
  const runtime = getState().runtimes[runtimeId];
  if (!ownLauncher(model) && runtime?.serverPath) {
    const devices = await listDevices(runtime.serverPath, runtime.dir, { libs: runtime.libs, isolated: Boolean(engineSheet(current.fork)?.isolated) });
    update((s) => { if (s.runtimes[runtimeId]) s.runtimes[runtimeId].devices = devices; });
  }
  for (let attempt = 0; attempt < 14; attempt += 1) {
    if (ticket !== current_()) throw superseded();
    let active;
    try {
      // Une place bornée se prend sur ce qui est libre maintenant (la voix du combo est déjà là).
      const placed = current.cardMiB ? { ...current, freeMiB: await freeVram() } : current;
      active = await startEngine(recipeFor(model, placed, { port: alone ? PORTS.engine : await portFor(model.id) }), { alone });
    } catch (error) {
      if (ticket !== current_()) throw superseded();
      // Un fichier qui annonce une couche MTP qu'il ne contient pas (convertisseur d'une autre
      // version) : on recharge en ignorant cette annonce avant de conclure à l'échec.
      if (error.tensors && model.profile?.mtp && !current.noNextn) { current = { ...current, noNextn: true, spec: { type: 'ngram' } }; continue; }
      if (error.fatal || exhausted(current) || ownLauncher(model)) throw error;
      current = smaller(current);
      continue;
    }
    let headroomMiB = await freeVram();
    // À côté d'autres modèles : un modèle inactif part avant que le contexte ne cède.
    while (freeMore && headroomMiB !== null && headroomMiB < headroomMinFor(model) && await freeMore()) headroomMiB = await freeVram();
    if (headroomMiB === null || headroomMiB >= headroomMinFor(model) || exhausted(current) || ownLauncher(model)) {
      return { active, tuning: current, headroomMiB };
    }
    current = smaller(current);
  }
  throw new Error('Impossible de charger le modèle avec une marge mémoire suffisante');
}

// ── Banc par étapes ─────────────────────────────────────────
// Une variable à la fois, à partir du meilleur réglage connu : spéculation, puis DFlash2,
// puis type de KV mesuré en profondeur, puis Flash Attention ou backend selon la carte.
// Chaque variante qui laisse moins de ~1,2 Gio libre est écartée, même si elle va vite.
