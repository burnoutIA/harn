import path from 'node:path';
import { appendFile, mkdir as makeDir, readFile, stat } from 'node:fs/promises';
import { MODELS, displayName, downloadUrl, hfSha256 } from './catalog.mjs';
import { download } from './download.mjs';
import { adoptLocalCopy, findLocalCopies } from './local-files.mjs';
import { DIRS } from './paths.mjs';
import { assess } from './planner.mjs';
import { installGemmaChallenge, installHyperQwen, installInk2, installLfm3, installPaiton, installRadiance, installRadianceGlimmer, installRadianceNative, installRadianceNemochonk, installStrata, installStrataInkling, installStrataPack, strataInklingTokenizer } from './runtimes.mjs';
import { getState, update } from './state.mjs';

// Fichiers d'un modèle : copies locales reprises, téléchargements vérifiés, journal d'installation.
// Chaque installation a son journal complet (data/logs/install-<modèle>.log) : c'est lui qu'on
// montre, et qu'on donne à pi, quand quelque chose échoue.
export const installLogPath = (id) => path.join(DIRS.logs, `install-${id}.log`);
export async function installModelFiles(model, { ggufDir: forcedDir = null } = {}) {
  const dir = path.join(DIRS.models, model.id);
  const logFile = installLogPath(model.id);
  await makeDir(DIRS.logs, { recursive: true });
  const log = (text) => appendFile(logFile, String(text).endsWith('\n') ? String(text) : `${text}\n`).catch(() => {});
  await log(`\n# ${new Date().toISOString()} · installation de ${displayName(model)}`);
  const note = (detail) => { log(detail); update((s) => { s.models[model.id].detail = detail; }); };
  update((s) => { s.models[model.id] = { ...(s.models[model.id] ?? {}), installing: true, error: null, detail: 'Recherche de fichiers déjà présents' }; });
  const files = model.files.map((file) => ({ repo: model.repo, ...file }));
  if (model.mmproj) files.push(model.mmproj);
  if (model.mtpDraft) files.push(model.mtpDraft);
  if (model.lora) files.push(model.lora);
  const paths = {};
  try {
    // Avant de télécharger : le fichier est peut-être déjà sur la machine (même nom, même taille).
    if (['hyperqwen', 'radiance', 'gemma-challenge', 'paiton'].includes(model.engine)) {
      // Ni GGUF ni copie locale à reprendre : l'installeur télécharge et prépare lui-même.
      const installers = {
        hyperqwen: ['Installation de HyperQwen (vLLM) et préparation du modèle', installHyperQwen],
        radiance: ['Installation de Radiance (image vLLM pour Radeon, ~10 Go) et des poids', installRadiance],
        'gemma-challenge': ['Installation du moteur du Gemma Challenge (vLLM) et préparation du modèle', (onLog) => installGemmaChallenge(model, onLog)],
        paiton: ['Installation de Paiton (image vLLM pour R9700, ~36 Go) et des poids (~42 Go, vérifiés)', (onLog) => installPaiton(model, onLog)],
      };
      const [label, install] = installers[model.engine];
      note(label);
      const onLog = (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); };
      await install(onLog);
      await log('Fichiers prêts.');
      update((s) => { s.models[model.id] = { installedAt: new Date().toISOString(), installing: false, files: [], paths: {} }; });
      return;
    }
    const local = await findLocalCopies(model.engine === 'strata' && !model.strataPack ? model.files : files);
    // Même contenu sous un autre nom dans un modèle installé (la table n-gram de Qwen4, commune à toutes ses
    // quantifications et à tous les dépôts) : repris par lien physique au lieu d'un nouveau téléchargement.
    for (const file of files.filter((f) => !local[f.name] && f.sha256)) {
      const owner = MODELS.find((m) => m.id !== model.id && getState().models[m.id]?.installedAt && m.files?.some((f) => f.sha256 === file.sha256));
      if (!owner) continue;
      const theirs = owner.files.find((f) => f.sha256 === file.sha256);
      const where = getState().models[owner.id].paths?.[theirs.name] ?? path.join(DIRS.models, owner.id, theirs.name);
      if ((await stat(where).catch(() => null))?.size === file.bytes) local[file.name] = where;
    }
    if (model.engine === 'strata' && !model.strataPack) {
      const context = assess(model, getState().hardware).context;
      const shards = model.files.map((file) => local[file.name]).filter(Boolean);
      const ggufDir = forcedDir ?? (shards.length === model.files.length && new Set(shards.map((p) => path.dirname(p))).size === 1 ? path.dirname(shards[0]) : null);
      note(ggufDir ? `Fichiers déjà présents dans ${ggufDir} : réutilisés, pas de téléchargement` : 'Installation de Strata et téléchargement du modèle');
      // Un nouveau commit de Strata remplace son dossier : les autres Flash-Next installés y sont
      // remis, et un moteur Strata encore chargé est arrêté avant.
      const state = getState();
      const others = MODELS.filter((m) => m.engine === 'strata' && m.id !== model.id && state.models[m.id]?.installedAt)
        .map((m) => ({ model: m, context: assess(m, state.hardware).context }));
      const beforeReplace = async () => {
        const { stopEngine } = await import('./engine.mjs');
        const loaded = Object.keys(getState().engines ?? {}).filter((id) => MODELS.find((m) => m.id === id)?.engine === 'strata');
        for (const id of loaded) await stopEngine(id);
      };
      await installStrata(model, context, (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); }, { ggufDir, others, beforeReplace });
    } else {
      for (const file of files) {
        // Une copie déjà sur le disque est reprise telle quelle : c'est le fichier de l'utilisateur,
        // on ne le compare pas à l'original. L'empreinte ne sert qu'à ce que Harn télécharge.
        if (local[file.name]) {
          const used = await adoptLocalCopy(local[file.name], path.join(dir, file.name));
          if (used !== path.join(dir, file.name)) paths[file.name] = used;
          note(`${file.name} déjà présent (${local[file.name]}) : réutilisé sans téléchargement`);
        } else {
          note(`Téléchargement de ${file.name}`);
          await downloadFile(model, file);
        }
      }
      // Le brouillon DFlash2 ne se télécharge qu'au banc, s'il est essayé : déjà sur la machine (un
      // profil LoRA reprend celui de sa base), il est repris dès maintenant, au même endroit.
      if (model.dflash && model.loraOf) {
        const dest = path.join(dir, model.dflash.name);
        const copy = (await findLocalCopies([model.dflash]))[model.dflash.name];
        if (copy && copy !== dest && await adoptLocalCopy(copy, dest) === dest) note(`${model.dflash.name} déjà présent (${copy}) : réutilisé sans téléchargement`);
      }
      // Le moteur sur mesure (ink2) se compile après les poids : il lit le dossier du modèle tel quel.
      if (model.engine === 'ink2') {
        note('Compilation du moteur sur mesure (dans la bulle) et de sa façade OpenAI');
        await installInk2(getState().hardware, (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); });
      }
      if (model.engine === 'lfm3') {
        note('Compilation du moteur sur mesure (dans la bulle) et de sa façade OpenAI');
        await installLfm3(getState().hardware, (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); });
      }
      // Strata pour Inkling : le moteur compilé (dans la bulle), son serveur, et le tokenizer qu'il lit.
      if (model.engine === 'strata-inkling') {
        note('Compilation de strata-inkling (dans la bulle) et installation du serveur de Strata');
        const onLog = (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); };
        const runtime = await installStrataInkling(getState().hardware, onLog);
        const file = (name) => paths[name] ?? path.join(dir, name);
        await strataInklingTokenizer(runtime, file('tokenizer.json'), file('chat_template.jinja'), onLog);
      }
      // Radiance natif : le serveur, ses noyaux RDNA4 et ses architectures, compilés dans la bulle.
      if (model.engine === 'radiance-native') {
        note('Compilation de Radiance (dans la bulle) : le serveur, les noyaux RDNA4 et les architectures');
        const onLog = (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); };
        const weights = paths[model.files[0].name] ?? path.join(dir, model.files[0].name);
        if (model.radianceBuild === 'nemochonk') await installRadianceNemochonk(getState().hardware, weights, onLog);
        else if (model.radianceBuild === 'glimmer') await installRadianceGlimmer(getState().hardware, onLog);
        else await installRadianceNative(getState().hardware, onLog);
      }
      // Un Flash-Next ajouté depuis Hugging Face : Strata le prépare à partir de ces fichiers.
      if (model.strataPack) {
        note('Préparation du modèle pour Strata');
        const first = paths[model.files[0].name] ?? path.join(dir, model.files[0].name);
        await installStrataPack(model, first, assess(model, getState().hardware).context, (line) => { log(line); update((s) => { s.models[model.id].log = String(line).slice(-400); }); });
      }
    }
  } catch (error) {
    await log(`ÉCHEC : ${error.message}`);
    throw new Error(`${error.message}${await lastLines(logFile)}`);
  }
  await log('Fichiers prêts.');
  update((s) => { s.models[model.id] = { installedAt: new Date().toISOString(), installing: false, files: files.map((file) => file.name), paths }; });
}
// Les dernières lignes utiles d'un journal : ce qu'un humain lira en premier.
async function lastLines(file, count = 3) {
  const { readFile: read } = await import('node:fs/promises');
  const text = await read(file, 'utf8').catch(() => '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const useful = lines.filter((l) => /error|erreur|échec|failed|not found|introuvable|impossible|denied|refus|traceback|exception|n'est pas reconnu/i.test(l));
  const pick = (useful.length ? useful : lines).slice(-count);
  return pick.length ? ` — ${pick.join(' · ').slice(0, 400)}` : '';
}
// L'empreinte d'un fichier de modèle : celle notée à l'ajout depuis Hugging Face, sinon celle que
// Hugging Face publie. Sans empreinte, pas de téléchargement : un GGUF est lu par le parseur
// du moteur, qui a déjà eu des failles exploitables par un fichier piégé.
async function expectedSha(file) {
  const sha = file.sha256 ?? await hfSha256(file.repo, file.name);
  if (!sha) throw new Error(`Hugging Face ne publie pas d’empreinte SHA-256 pour ${file.name} (${file.repo}) : fichier non vérifiable, téléchargement refusé.`);
  return sha;
}
export async function downloadFile(model, file) {
  return download({
    id: `model:${model.id}:${file.name}`,
    label: file.name,
    // remote : le fichier pris ailleurs dans le dépôt sous un autre nom (Qwen4 UD-Q5_K_XL : la table
    // engram Q8_0 du dossier Q8_0, même contenu au numéro de fichier près, posée comme fichier 2 sur 2).
    url: downloadUrl(file.repo, file.remote ?? file.name),
    dest: path.join(DIRS.models, model.id, file.name),
    expectedBytes: file.bytes,
    sha256: await expectedSha(file),
  });
}
