import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Tout vit dans le dépôt : runtimes, modèles, état. Déplacer le dossier déplace l'installation.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const fromRoot = (...parts) => path.join(ROOT, ...parts);

// Les réglages propres à une machine (ports, HARN_HOME…) vivent dans .env à la racine, ignoré
// par git : on ne modifie plus ce fichier, et les mises à jour passent sans conflit. Une variable
// déjà posée dans l'environnement garde la priorité.
try { process.loadEnvFile(fromRoot('.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }

// HARN_HOME : l'installation (état, modèles, moteurs) ailleurs que dans le dépôt. Les tests s'en
// servent pour ne jamais toucher à la vraie installation ; le code et l'interface restent ici.
export const HOME = process.env.HARN_HOME ? path.resolve(process.env.HARN_HOME) : ROOT;
const fromHome = (...parts) => path.join(HOME, ...parts);

export const DIRS = {
  runtime: fromHome('runtime'),
  models: fromHome('models'),
  data: fromHome('data'),
  logs: fromHome('data', 'logs'),
  downloads: fromHome('runtime', 'downloads'),
  piAgent: fromHome('data', 'pi-agent'),
  agents: fromHome('data', 'agents'),
  workspace: fromHome('workspace'),
  public: fromRoot('public'),
};

// Un seul port local : interface, API de contrôle et endpoint OpenAI. Le moteur reste interne.
// lan : l'endpoint OpenAI seul, ouvert au réseau local à la demande (clé exigée).
export const PORTS = {
  app: Number(process.env.HARN_PORT ?? 4747),
  lan: Number(process.env.HARN_LAN_PORT ?? 4748),
  engine: Number(process.env.HARN_ENGINE_PORT ?? 4749),
  strata: Number(process.env.HARN_STRATA_PORT ?? 4750),
  hyperqwen: Number(process.env.HARN_HYPERQWEN_PORT ?? 4751),
  gemmaChallenge: Number(process.env.HARN_GEMMA_CHALLENGE_PORT ?? 4752),
  radiance: Number(process.env.HARN_RADIANCE_PORT ?? 4753),
  // La voix des agents (un modèle de voix sous vLLM-Omni, voice.mjs).
  voice: Number(process.env.HARN_VOICE_PORT ?? 4754),
  // Les moteurs sur mesure (burnoutIA/moteurs) : leur façade OpenAI.
  ink2: Number(process.env.HARN_INK2_PORT ?? 4755),
  lfm3: Number(process.env.HARN_LFM3_PORT ?? 4756),
  // Strata pour Inkling 2 Mini (strata-inkling, son serveur OpenAI).
  strataInkling: Number(process.env.HARN_STRATA_INKLING_PORT ?? 4757),
  // Radiance natif (StillDeadcode, C++/HIP), son serveur OpenAI.
  radianceNative: Number(process.env.HARN_RADIANCE_NATIVE_PORT ?? 4758),
  // La musique (ACE-Step 1.5, music.mjs) : le serveur de Harn, src/assets/ace-step/serve.py.
  music: Number(process.env.HARN_MUSIC_PORT ?? 4759),
  // Paiton (ElioVP, vLLM pour la R9700 dans Podman).
  paiton: Number(process.env.HARN_PAITON_PORT ?? 4760),
};
