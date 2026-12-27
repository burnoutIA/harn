import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { profileFromMetadata, readGgufFile } from './gguf.mjs';
import { DIRS } from './paths.mjs';
import { getState } from './state.mjs';

// Un modèle de texte tiendrait-il à côté d'un autre, même servi par un moteur qui se réserve
// d'habitude toute la carte ? Une estimation, demandée par « estimation: true » dans /v1/combos/plan :
// sans elle, rien d'ici ne sert, et le calcul de combo.mjs reste le seul. Rien n'est chargé.
//
//   place = poids + marge du moteur + cache par token × contexte
//
// Les poids et la forme du cache se lisent dans l'en-tête des fichiers (GGUF, .rad, safetensors) : rien
// n'est écrit par modèle. Un MoE qui ne tient pas entier peut laisser une partie de ses experts en RAM.
// Seul le moteur est décrit ici :
//   marge : Mio pris en plus des poids et du cache ;
//   octets : la taille d'une valeur du cache (1 : int8 ou fp8, 2 : f16) ;
//   experts : sait laisser des experts en RAM ;
//   cacheMax : au-delà de ce nombre de tokens, il garde lui-même le cache en RAM ;
//   embeddingRam : l'embedding d'entrée reste en RAM ;
//   lancement : (trouvé) → ce qu'on ajoute à son réglage pour qu'il se limite à la place trouvée ; absent, il ne
//     se lance pas à côté d'un autre, même avec l'option ;
//   releve : ce que son dernier chargement a noté dans son journal, préféré à l'estimation des poids.
const GiB = 1024;
// vLLM note ce qu'il a pris hors cache : poids, pointe de calcul, graphes.
const vllm = (log) => {
  const m = [...log.matchAll(/Actual usage is ([\d.]+) GiB for consumed memory[^,]*, ([\d.]+) GiB for peak activation(?:, and ([\d.]+) GiB)?/g)].at(-1);
  return m ? { horsCacheMiB: (Number(m[1]) + Number(m[2]) + Number(m[3] ?? 0)) * GiB } : null;
};
export const MOTEURS = {
  llama: { marge: 1024, octets: 34 / 32, experts: true },
  // La version qui partage ses experts avec la RAM (nemochonk) garde son cache en bf16, avec un index à côté (loading.mjs, tiered).
  'radiance-native': { marge: 1640, octets: (model) => (model.radianceBuild === 'nemochonk' ? 2.5 : 34 / 32), experts: true, embeddingRam: true },
  // Son cache d'experts prend ce qu'on lui laisse (--vram-reserve-mib) ; brouillon et tampons : le reste de la marge.
  strata: { marge: 3072, octets: 34 / 32, experts: true, cacheMax: 32768, embeddingRam: true },
  // Garde une copie fp16 des poids pour lire les prompts. « chargé : 5.79 Gio utilisés sur la carte (ctx 131072) »
  // Ne prend que ses poids et son cache : le contexte suffit à le limiter.
  lfm3: { marge: 3400, octets: 2, experts: false, lancement: () => ({}), releve: (log) => {
    const m = [...log.matchAll(/chargé : ([\d.]+) Gio utilisés sur la carte \(ctx (\d+)\)/g)].at(-1);
    return m ? { totalMiB: Number(m[1]) * GiB, context: Number(m[2]) } : null;
  } },
  paiton: { marge: 3600, octets: 1.1, experts: false, embeddingRam: true, releve: vllm },
};
// Moins d'experts que ça sur la carte : la RAM ferait tout, trop lent pour le proposer.
const PART_EXPERTS_MIN = 0.15;
// Raccourcir le contexte jusque-là avant de mettre des experts en RAM.
const CONTEXTE_CONFORT = 65536;
const RAM_LIBRE_MIB = 12 * GiB; // laissés au système et aux autres programmes
const STEP = 4096;
const MiB = 2 ** 20;

// ── Lire les fichiers ──
// Chaque lecteur rend { tenseurs: [[nom, octets, expert]], cache } ; cache : les valeurs (K + V) qu'un token garde.
// Tables lues par simple recherche (n-gram de Qwen4) : les moteurs les laissent en RAM.
const TABLE = /ngram|per_layer_token_embd/i;
const EMBEDDING = /(^|\.)(token_embd|embed_tokens)\.weight$/;
const EXPERT = /_exps\b|\.experts\./;

// Couches d'attention pleine × têtes KV × dimension × 2. Les couches à fenêtre glissante et linéaires ne
// suivent pas le contexte ; une couche jouée en boucle garde un cache par passage.
export function valeursParToken(meta) {
  const m = (key) => meta[key] ?? meta[`text_config.${key}`];
  const n = (key) => (m(key) === undefined || m(key) === '' ? null : Number(m(key)));
  const list = (key) => { const v = m(key); return Array.isArray(v) ? v : v ? String(v).split(/[\s,]+/) : null; };
  const layers = n('num_hidden_layers') ?? n('n_layers');
  const heads = n('num_key_value_heads') ?? n('n_kv_heads') ?? n('n_head_kv');
  const dim = n('head_dim');
  if (!layers || !heads || !dim) return null;
  const types = list('layer_types');
  const local = list('local_layer_ids')?.map(Number);
  const pattern = m('hybrid_layer_pattern');
  const every = n('full_attention_interval');
  const full = (i) => (types ? types[i] === 'full_attention' : local ? !local.includes(i) : typeof pattern === 'string' ? pattern[i] === '*' : every ? (i + 1) % every === 0 : true);
  const passes = n('loop_config.num_passes') ?? 1;
  const looped = (i) => i >= (n('loop_config.core_start') ?? 0) && i < (n('loop_config.core_end') ?? 0);
  let count = 0;
  for (let i = 0; i < layers; i += 1) if (full(i)) count += looped(i) ? passes : 1;
  return count * heads * dim * 2;
}

async function at(handle, position, length) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead < length) throw new Error('fichier plus court que son en-tête');
  return buffer;
}

// Radiance (.rad, abi/rad_format.h) : l'en-tête donne la place des noms, des métadonnées et des poids.
async function lireRad(file) {
  const handle = await open(file, 'r');
  try {
    const head = await at(handle, 0, 248);
    if (head.toString('latin1', 0, 4) !== 'RAD1' || head.readUInt32LE(4) !== 2) throw new Error('format .rad inconnu');
    const u = (b, o) => Number(b.readBigUInt64LE(o));
    const [KV, ENTRY] = [24, 136];
    if ([u(head, 64), u(head, 80) * KV, u(head, 96) * ENTRY].some((n) => !(n < 2 ** 28))) throw new Error('en-tête .rad illisible');
    const strings = await at(handle, u(head, 56), u(head, 64));
    const str = (o) => strings.toString('utf8', o, strings.indexOf(0, o));
    const kv = await at(handle, u(head, 72), u(head, 80) * KV);
    const meta = {};
    for (let i = 0; i < kv.length; i += KV) {
      const type = kv.readUInt32LE(i + 8);
      meta[str(u(kv, i))] = type === 100 ? kv.readDoubleLE(i + 16) : type === 1 ? Number(kv.readBigInt64LE(i + 16)) : str(u(kv, i + 16));
    }
    const dir = await at(handle, u(head, 88), u(head, 96) * ENTRY);
    const tenseurs = [];
    for (let i = 0; i < dir.length; i += ENTRY) tenseurs.push([str(u(dir, i)), u(dir, i + 112), dir.readInt32LE(i + 84) >= 0]);
    return { tenseurs, cache: valeursParToken(meta) };
  } finally {
    await handle.close();
  }
}

async function lireSafetensors(files, config) {
  const tenseurs = [];
  for (const file of files) {
    const handle = await open(file, 'r');
    try {
      const size = Number((await at(handle, 0, 8)).readBigUInt64LE(0));
      if (size > 2 ** 28) throw new Error('en-tête safetensors illisible');
      for (const [name, t] of Object.entries(JSON.parse((await at(handle, 8, size)).toString('utf8')))) {
        // Un fichier à part porte parfois le seul nom utile (ngram/….safetensors : « codes »).
        if (name !== '__metadata__') tenseurs.push([`${path.basename(path.dirname(file))}/${path.basename(file, '.safetensors')}/${name}`, t.data_offsets[1] - t.data_offsets[0], EXPERT.test(name)]);
      }
    } finally {
      await handle.close();
    }
  }
  const text = config.text_config ?? config;
  return { tenseurs, cache: valeursParToken(text) };
}

async function lireGguf(files) {
  const tenseurs = [];
  let cache = null;
  for (const file of files) {
    const header = await readGgufFile(file);
    const known = Object.entries(header.tensorBytes);
    for (const [name, bytes] of known) tenseurs.push([name, bytes, EXPERT.test(name)]);
    // La taille du dernier tenseur n'est pas dans l'en-tête : ce qui reste du fichier.
    const rest = statSync(file).size - known.reduce((sum, [, bytes]) => sum + bytes, 0);
    if (header.lastTensor && rest > 0) tenseurs.push([header.lastTensor, rest, EXPERT.test(header.lastTensor)]);
    if (header.meta['general.architecture'] && header.meta[`${header.meta['general.architecture']}.block_count`]) cache ??= profileFromMetadata(header).kvBytesPerToken.f16 / 2;
  }
  return { tenseurs, cache };
}

function sousDossiers(dir, depth = 7) {
  const out = [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) try { isDir = statSync(full).isDirectory(); } catch { continue; }
    if (isDir) { if (depth > 0) out.push(...sousDossiers(full, depth - 1)); } else out.push(full);
  }
  return out;
}

// Les fichiers de poids, là où le moteur les prend.
function fichiersDe(model) {
  const state = getState();
  if (model.engine === 'strata') {
    const runtime = state.runtimes?.[`strata-${model.strataModel}`];
    const config = JSON.parse(readFileSync(path.join(runtime.dir, runtime.config), 'utf8').replace(/^\uFEFF/, ''));
    const first = config.args[config.args.indexOf('--native') + 1];
    const base = path.basename(first).replace(/-\d+-of-\d+\.gguf$/, '');
    return readdirSync(path.dirname(first)).filter((f) => f.startsWith(base) && f.endsWith('.gguf')).map((f) => path.join(path.dirname(first), f));
  }
  const dir = path.join(DIRS.models, model.id);
  const named = [...(model.files ?? []), ...(model.mmproj ? [model.mmproj] : [])].map((f) => state.models[model.id]?.paths?.[f.name] ?? path.join(dir, f.name)).filter((f) => existsSync(f) && /\.(gguf|rad)$/.test(f));
  return named.length ? named : sousDossiers(dir).filter((f) => f.endsWith('.safetensors'));
}

const lus = new Map(); // clé : fichiers et dates → le résultat ; un en-tête n'est lu qu'une fois
async function lire(model) {
  const files = fichiersDe(model);
  if (!files.length) throw new Error('poids introuvables sur le disque');
  const key = files.map((f) => `${f}:${statSync(f).mtimeMs}`).join('|');
  if (!lus.has(key)) {
    const job = files[0].endsWith('.rad') ? lireRad(files[0]) : files[0].endsWith('.gguf') ? lireGguf(files)
      : lireSafetensors(files, JSON.parse(readFileSync(sousDossiers(path.join(DIRS.models, model.id)).find((f) => f.endsWith('config.json')), 'utf8')));
    lus.set(key, job);
    job.catch(() => lus.delete(key));
  }
  return lus.get(key);
}

function releveDe(model, engine) {
  if (!engine.releve) return null;
  try { return engine.releve(readFileSync(path.join(DIRS.logs, `engine-${model.id}.log`), 'utf8')); } catch { return null; }
}

// ── Estimer ──
// Ce qu'un modèle demande, en Mio : fixe (sur la carte quoi qu'il arrive), experts, enRam, et cache(contexte).
export async function besoins(model) {
  const engine = MOTEURS[model.engine];
  if (!engine) throw new Error(`moteur ${model.engine} non décrit`);
  const { tenseurs, cache } = await lire(model);
  let fixe = 0; let experts = 0; let enRam = 0;
  for (const [name, bytes, expert] of tenseurs) {
    if (TABLE.test(name) || (engine.embeddingRam && EMBEDDING.test(name))) enRam += bytes / MiB;
    else if (expert) experts += bytes / MiB;
    else fixe += bytes / MiB;
  }
  if (!cache && !model.kvBytesPerToken) throw new Error('forme du cache illisible');
  const parToken = cache ? cache * (typeof engine.octets === 'function' ? engine.octets(model) : engine.octets) : Object.values(model.kvBytesPerToken)[0];
  const cacheMiB = (context) => (Math.min(context, engine.cacheMax ?? Infinity) * parToken) / MiB;
  const releve = releveDe(model, engine);
  if (releve?.horsCacheMiB) return { fixe: releve.horsCacheMiB, experts: 0, enRam, cacheMiB, engine, source: 'relevé' };
  // totalMiB est l'occupation de toute la carte : chargé à côté d'une voix, le moteur la compte aussi. Jamais moins
  // que ce qu'il prend : le relevé ne sert que s'il est sous l'estimation.
  const seul = releve?.totalMiB ? releve.totalMiB - cacheMiB(releve.context) : null;
  if (seul > 0 && seul < fixe + experts + engine.marge) return { fixe: seul, experts: 0, enRam, cacheMiB, engine, source: 'relevé' };
  return { fixe: fixe + engine.marge, experts, enRam, cacheMiB, engine, source: 'fichiers' };
}

// Dans placeMiB : { ok, context, needMiB, expertsEnRamMiB, source } ; ok faux : manqueMiB ou raison.
export async function estimer(model, { placeMiB, ramMiB, contextMax, floor }) {
  const b = await besoins(model);
  const max = Math.floor(contextMax / STEP) * STEP;
  const besoin = (context) => b.fixe + b.experts + b.cacheMiB(context);
  // Le plus grand contexte qui tient, tous les experts sur la carte.
  const entier = (least) => { for (let c = max; c >= least; c -= STEP) if (besoin(c) <= placeMiB) return c; return null; };
  const done = (context, needMiB, expertsEnRamMiB) => ({ ok: true, context, needMiB: Math.round(needMiB), expertsEnRamMiB: Math.round(expertsEnRamMiB), source: b.source });
  if (b.enRam > ramMiB) return { ok: false, source: b.source, raison: 'pas assez de RAM' };
  const confort = entier(Math.min(max, Math.max(floor, CONTEXTE_CONFORT)));
  if (confort) return done(confort, besoin(confort), 0);
  let raison = null;
  if (b.experts && b.engine.experts) {
    for (let c = max; c >= floor; c -= STEP) {
      const surCarte = placeMiB - b.fixe - b.cacheMiB(c);
      if (surCarte < b.experts * PART_EXPERTS_MIN) continue;
      if (b.enRam + b.experts - surCarte > ramMiB) { raison = 'pas assez de RAM pour ses experts'; break; }
      return done(c, placeMiB, b.experts - surCarte);
    }
  }
  const court = entier(floor);
  if (court) return done(court, besoin(court), 0);
  return { ok: false, source: b.source, needMiB: Math.round(besoin(floor)), manqueMiB: Math.max(1, Math.round(besoin(floor) - placeMiB)), raison };
}

export const ramPourModeles = () => Math.max(0, (getState().hardware?.ramGiB ?? 0) * GiB - RAM_LIBRE_MIB);
