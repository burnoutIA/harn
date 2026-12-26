import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, constants, lstat, mkdir, readdir, readlink, realpath, rename, rm, statfs, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { DIRS } from './paths.mjs';
import { bus, getState, update } from './state.mjs';

// Les emplacements des modèles : models/ (le principal) et des dossiers secondaires sur d'autres
// disques (state.storage.roots), choisis à l'installation ou rejoints par « Déplacer ».
//
// Un modèle placé ailleurs garde son chemin habituel : models/<unité> devient un lien symbolique vers
// <emplacement>/<unité>. Tout Harn (et les moteurs, Strata, Radiance…) continue de lire models/<id>
// sans savoir où sont les fichiers. Les unités :
//   - un modèle de texte : models/<id> ;
//   - un modèle d'images ou de voix : models/image/<id>, models/voice/<id> ;
//   - la musique (poids partagés par ses modèles) : models/music ;
//   - les données de Strata (partagées) : models/strata-data.
// Un disque pas monté laisse un lien qui ne mène nulle part : le modèle est « sur un disque absent »,
// jamais oublié pour autant.

const failure = (status, message) => Object.assign(new Error(message), { status });
const storageState = () => getState().storage ?? {};
const MAIN = () => DIRS.models;
export const secondaryRoots = () => storageState().roots ?? [];
// Où va un modèle quand personne n'a choisi (une installation lancée par pi) : le principal sauf réglage.
export const defaultRoot = () => {
  const wanted = storageState().default;
  return wanted && secondaryRoots().includes(wanted) ? wanted : MAIN();
};

const unitPath = (rel) => path.join(MAIN(), rel);
const inside = (root, p) => p === root || p.startsWith(root + path.sep);
const SAFE_REL = /^(?:[\w.-]+|(?:image|voice)\/[\w.-]+)$/;
const checkRel = (rel) => { if (!SAFE_REL.test(rel) || rel.split('/').some((part) => part === '..' || part === '.')) throw failure(400, `Unité inconnue : ${rel}`); };

async function rootInfo(dir) {
  const mounted = (await lstat(dir).catch(() => null))?.isDirectory() ?? false;
  const fs = mounted ? await statfs(dir).catch(() => null) : null;
  return { dir, main: dir === MAIN(), mounted, freeBytes: fs ? fs.bavail * fs.bsize : null, totalBytes: fs ? fs.blocks * fs.bsize : null, default: dir === defaultRoot() };
}
export const storageRoots = () => Promise.all([MAIN(), ...secondaryRoots()].map(rootInfo));

// ── Les emplacements secondaires ──
export async function addRoot(dir) {
  const wanted = path.resolve(String(dir ?? '').trim() || '.');
  if (!path.isAbsolute(String(dir ?? '').trim())) throw failure(400, 'Un chemin complet, qui commence par /');
  if (wanted === MAIN() || inside(MAIN(), wanted) || inside(wanted, MAIN())) throw failure(400, 'Ce dossier est (ou contient) le dossier principal des modèles');
  if (secondaryRoots().includes(wanted)) return storageRoots();
  // Le dossier doit exister : un disque pas monté ne doit pas devenir un dossier vide sur le disque système.
  if (!(await lstat(wanted).catch(() => null))?.isDirectory()) throw failure(400, `Dossier introuvable : ${wanted} (créez-le, ou montez son disque)`);
  await access(wanted, constants.W_OK).catch(() => { throw failure(400, `Harn ne peut pas écrire dans ${wanted}`); });
  update((s) => { s.storage = { ...(s.storage ?? {}), roots: [...(s.storage?.roots ?? []), wanted] }; });
  return storageRoots();
}
export async function removeRoot(dir) {
  const used = (await listUnits()).filter((u) => u.root === dir);
  if (used.length) throw failure(409, `Des modèles y sont encore : ${used.map((u) => u.label).join(', ')}. Déplacez-les d’abord.`);
  update((s) => {
    s.storage = { ...(s.storage ?? {}), roots: (s.storage?.roots ?? []).filter((r) => r !== dir) };
    if (s.storage.default === dir) s.storage.default = null;
  });
  return storageRoots();
}
export function setDefaultRoot(dir) {
  if (dir && dir !== MAIN() && !secondaryRoots().includes(dir)) throw failure(404, 'Emplacement inconnu');
  update((s) => { s.storage = { ...(s.storage ?? {}), default: dir && dir !== MAIN() ? dir : null }; });
}
// L'emplacement demandé pour une installation : un connu et monté, sinon celui par défaut.
export async function resolveRoot(wanted) {
  const dir = wanted || defaultRoot();
  if (dir !== MAIN() && !secondaryRoots().includes(dir)) throw failure(400, `Emplacement inconnu : ${dir}`);
  if (!(await rootInfo(dir)).mounted) throw failure(409, `Le disque de ${dir} n’est pas monté`);
  return dir;
}

// ── Où est une unité ──
// root : l'emplacement qui la contient ; missing : un lien vers un disque absent.
export async function locate(rel) {
  checkRel(rel);
  const p = unitPath(rel);
  const info = await lstat(p).catch(() => null);
  if (!info) return { rel, exists: false, root: null, missing: false };
  if (!info.isSymbolicLink()) return { rel, exists: true, root: MAIN(), missing: false, target: p };
  const target = path.resolve(path.dirname(p), await readlink(p));
  const root = secondaryRoots().find((r) => inside(r, target)) ?? path.dirname(target);
  return { rel, exists: true, root, missing: !existsSync(target), target };
}
// Un dossier de models/ qui est un lien vers un disque absent (voice.mjs : ne pas l'oublier).
export async function onMissingDisk(p) {
  const info = await lstat(p).catch(() => null);
  return Boolean(info?.isSymbolicLink() && !existsSync(p));
}

// Avant une installation : l'unité qui n'existe pas encore est créée sur l'emplacement voulu (et
// reliée depuis models/). Une unité déjà là reste où elle est.
export async function placeUnit(rel, wanted = null) {
  checkRel(rel);
  const p = unitPath(rel);
  if (await lstat(p).catch(() => null)) {
    const where = await locate(rel);
    if (where.missing) throw failure(409, `Les fichiers de ${rel} sont sur un disque absent (${where.root}) : montez-le d’abord`);
    return where.root;
  }
  const root = await resolveRoot(wanted);
  if (root === MAIN()) { await mkdir(p, { recursive: true }); return root; }
  const target = path.join(root, rel);
  await mkdir(target, { recursive: true });
  await mkdir(path.dirname(p), { recursive: true });
  await symlink(target, p);
  return root;
}

// Supprimer une unité : ses fichiers où qu'ils soient, puis son lien. Un rm récursif sur le lien
// n'effacerait que lui et laisserait les fichiers sur l'autre disque.
export async function removeUnit(p) {
  const info = await lstat(p).catch(() => null);
  if (!info) return;
  if (info.isSymbolicLink()) {
    const target = path.resolve(path.dirname(p), await readlink(p));
    if (secondaryRoots().some((r) => inside(r, target) && target !== r)) await rm(target, { recursive: true, force: true });
    await unlink(p);
    return;
  }
  await rm(p, { recursive: true, force: true });
}

// ── Les unités et leur taille ──
const run = (command, args) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  child.on('error', reject);
  child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} : ${err.trim().split('\n').pop() ?? code}`))));
});
// Octets réels (du -sb suit le lien de tête, compte une fois les liens physiques).
const sizeOf = async (dir) => Number((await run('du', ['-sbL', dir]).catch(() => '0')).split(/\s/)[0]) || 0;

const sizes = new Map();
let sizing = null;
async function measure(units) {
  for (const unit of units) if (!unit.missing) sizes.set(unit.rel, { bytes: await sizeOf(unitPath(unit.rel)), at: Date.now() });
}

// Ce qui se déplace, avec un nom lisible. labels : id → nom (catalogue, images, voix), donné par main.mjs.
export async function listUnits(labels = {}) {
  const units = [];
  for (const entry of await readdir(MAIN(), { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith('.') || /\.harn-(move|old)$/.test(entry.name)) continue;
    if (entry.name === 'image' || entry.name === 'voice') {
      for (const sub of await readdir(unitPath(entry.name), { withFileTypes: true }).catch(() => [])) {
        if (sub.name === 'shared' || sub.name.startsWith('.') || /\.harn-(move|old)$/.test(sub.name)) continue;
        if (sub.isDirectory() || sub.isSymbolicLink()) units.push(`${entry.name}/${sub.name}`);
      }
      continue;
    }
    if (entry.isDirectory() || entry.isSymbolicLink()) units.push(entry.name);
  }
  const located = await Promise.all(units.map(locate));
  const stale = located.filter((u) => !u.missing && Date.now() - (sizes.get(u.rel)?.at ?? 0) > 10 * 60_000);
  if (stale.length && !sizing) sizing = measure(stale).finally(() => { sizing = null; bus.emit('storage'); });
  return located.map((u) => ({
    rel: u.rel, root: u.root, missing: u.missing, bytes: sizes.get(u.rel)?.bytes ?? null,
    kind: u.rel.startsWith('image/') ? 'image' : u.rel.startsWith('voice/') ? 'voice' : u.rel === 'music' ? 'music' : u.rel === 'strata-data' ? 'strata' : 'text',
    label: labels[u.rel] ?? (u.rel === 'music' ? 'Musique (ACE-Step)' : u.rel === 'strata-data' ? 'Données de Strata' : u.rel),
    moving: moves.get(u.rel) ?? null,
  }));
}

// ── Déplacer ──
// Copie complète à côté de la destination, vérifiée (même taille), puis bascule : l'ancienne copie
// n'est effacée qu'une fois la nouvelle en place. busy(rel) : le modèle sert ou s'installe (main.mjs).
const moves = new Map();
export function moveUnit(rel, toRoot, { busy = () => null } = {}) {
  checkRel(rel);
  if (moves.has(rel)) return Promise.reject(failure(409, 'Déplacement déjà en cours'));
  const reason = busy(rel);
  if (reason) return Promise.reject(failure(409, reason));
  const job = (async () => {
    const root = await resolveRoot(toRoot);
    const where = await locate(rel);
    if (!where.exists) throw failure(404, `Rien à déplacer : ${rel}`);
    if (where.missing) throw failure(409, `Les fichiers de ${rel} sont sur un disque absent (${where.root})`);
    if (where.root === root) return { rel, root };
    const source = await realpath(unitPath(rel));
    const bytes = await sizeOf(source);
    const free = (await rootInfo(root)).freeBytes ?? 0;
    if (free < bytes + 2e9) throw failure(409, `Pas assez de place sur ${root} : ${(bytes / 1e9).toFixed(1)} Go à copier, ${(free / 1e9).toFixed(1)} Go libres`);
    const dest = root === MAIN() ? unitPath(rel) : path.join(root, rel);
    const temp = `${dest}.harn-move`;
    moves.set(rel, { to: root, bytes, startedAt: Date.now() });
    bus.emit('storage');
    await rm(temp, { recursive: true, force: true });
    await mkdir(path.dirname(temp), { recursive: true });
    await run('cp', ['-a', '--', source, temp]);
    const copied = await sizeOf(temp);
    if (copied !== bytes) { await rm(temp, { recursive: true, force: true }); throw new Error(`Copie incomplète de ${rel} (${copied} octets sur ${bytes}) : rien n’a changé`); }
    const link = unitPath(rel);
    if (root === MAIN()) {
      // Retour sur le principal : le lien laisse la place au dossier, puis l'autre copie part.
      await unlink(link);
      await rename(temp, link);
    } else {
      if (await lstat(dest).catch(() => null)) await rm(dest, { recursive: true, force: true });
      await rename(temp, dest);
      const old = `${link}.harn-old`;
      const wasLink = (await lstat(link)).isSymbolicLink();
      if (wasLink) await unlink(link); else await rename(link, old);
      await symlink(dest, link);
      if (!wasLink) await rm(old, { recursive: true, force: true });
    }
    if (source !== dest && !inside(MAIN(), source)) await rm(source, { recursive: true, force: true });
    sizes.set(rel, { bytes, at: Date.now() });
    return { rel, root, bytes };
  })().finally(() => { moves.delete(rel); bus.emit('storage'); });
  return job;
}
