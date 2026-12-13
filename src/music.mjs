import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { activate } from './activation.mjs';
import { killTree, spareRuntime, stopEngine } from './engine.mjs';
import { holdGpu, releaseGpu, withGpu } from './gpu-queue.mjs';
import { sampleGpu } from './hardware.mjs';
import { getLive } from './metrics.mjs';
import { AUDIO_FORMATS, BASE_TASKS, componentsOf, MUSIC_MODELS, musicModelById, musicRequest, TRACKS } from './music-models.mjs';
import { DIRS, PORTS } from './paths.mjs';
import { installMusicEngine, MUSIC_ASSETS } from './runtimes.mjs';
import { bus, getState, update } from './state.mjs';
import { stopVoice } from './voice.mjs';

// La musique : ACE-Step 1.5 (music-models.mjs) servi par src/assets/ace-step/serve.py, un serveur
// qui garde ses modèles chargés le temps d'une séance de composition. Démarré à la première
// demande (une application par /v1/audio/music, ou la vue Modèles), arrêté après dix minutes sans
// rien générer, ou dès qu'un modèle de texte, une image ou la voix veulent la carte. Le modèle de
// texte déchargé pour lui revient quand il s'arrête de lui-même.
//
// Chaque morceau est rangé dans le dossier de la musique (réglable : un disque à part, la musique
// s'accumule), avec à côté un .json : la demande et ce que le modèle de langue a choisi.

const IDLE_MS = 10 * 60_000;
const START_TIMEOUT_MS = 10 * 60_000;
const GENERATE_TIMEOUT_MS = 30 * 60_000;
const MAX_SRC_BYTES = 100 * 1024 * 1024;
const CHECKPOINTS = () => path.join(DIRS.models, 'music', 'checkpoints');
const DEFAULT_OUTPUT = () => path.join(DIRS.data, 'music');
const failure = (status, message) => Object.assign(new Error(message), { status });

const musicState = () => getState().music ?? {};
const patch = (fields) => update((s) => { s.music = { ...(s.music ?? {}), ...fields }; });
const patchModel = (id, fields) => update((s) => { s.music ??= {}; (s.music.models ??= {})[id] = { ...(s.music.models[id] ?? {}), ...fields }; });
const entryOf = (id) => musicState().models?.[id] ?? {};
const engine = () => getState().runtimes?.['ace-step'] ?? null;
const vendor = () => getState().hardware?.primary?.vendor ?? null;
// PyTorch tourne sur une carte Nvidia (Cuda) ou une Radeon (ROCm) : rien d'autre ici.
export const musicHere = () => process.platform === 'linux' && ['nvidia', 'amd'].includes(vendor());
const NO_MUSIC_HERE = 'La musique demande Linux et une carte Nvidia ou une Radeon (PyTorch Cuda ou ROCm)';

// Installé : le moteur pour cette carte, et chaque composant du modèle sur le disque.
const installedHere = (id) => {
  const model = musicModelById(id);
  const runtime = engine();
  return Boolean(model && entryOf(id).installedAt && runtime?.vendor === vendor() && existsSync(runtime.venv)
    && componentsOf(model).every((c) => existsSync(path.join(CHECKPOINTS(), c))));
};
const installedModels = () => MUSIC_MODELS.filter((m) => installedHere(m.id));
export const musicInstalled = () => installedModels().length > 0;
// Pour le ménage de models/ (cleanup.mjs) : tout models/music, installé ou non. Des poids posés là
// avant l'installation (la disposition d'ACE-Step) sont repris par elle sans retéléchargement.
export const musicPathsInUse = () => [path.join(DIRS.models, 'music')];

// ── Le dossier de la musique ──
export const outputDir = () => musicState().outputDir || DEFAULT_OUTPUT();
export async function setOutputDir(dir) {
  const wanted = String(dir ?? '').trim();
  if (!wanted) { patch({ outputDir: null }); return outputDir(); }
  if (!path.isAbsolute(wanted)) throw failure(400, 'Un chemin complet, qui commence par /');
  // Le dossier doit exister : un disque pas encore monté ne doit pas devenir un dossier vide sur le
  // disque système.
  if (!(await stat(wanted).catch(() => null))?.isDirectory()) throw failure(400, `Dossier introuvable : ${wanted} (un disque pas monté ?)`);
  patch({ outputDir: wanted });
  return wanted;
}
async function ensureOutput() {
  const dir = outputDir();
  if (dir === DEFAULT_OUTPUT()) await mkdir(dir, { recursive: true });
  if (!(await stat(dir).catch(() => null))?.isDirectory()) throw failure(409, `Le dossier de la musique est introuvable : ${dir}. Un disque pas monté ? À changer dans la vue Modèles, onglet Musique.`);
  return dir;
}

// ── Installation ──
const installs = new Map();
export function installMusicModel(id) {
  const model = musicModelById(id);
  if (!model) return Promise.reject(failure(404, 'Modèle de musique inconnu'));
  if (!musicHere()) return Promise.reject(failure(409, NO_MUSIC_HERE));
  if (!installs.has(id)) {
    installs.set(id, (async () => {
      patchModel(id, { installing: true, detail: 'Moteur ACE-Step', error: null });
      let last = '';
      const onLog = (line) => {
        const text = String(line).trim().split('\n').pop()?.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 160);
        if (text && text !== last) { last = text; patchModel(id, { detail: text }); }
      };
      try {
        const runtime = await installMusicEngine(vendor(), onLog);
        patchModel(id, { detail: 'Poids du modèle' });
        await runServe(runtime, ['download', '--components', componentsOf(model).join(',')], onLog);
        patchModel(id, { installing: false, detail: null, error: null, installedAt: new Date().toISOString() });
        if (!musicState().selected) patch({ selected: id });
        bus.emit('toast', `${model.name} est installé`);
      } catch (error) {
        patchModel(id, { installing: false, detail: null, error: error.message });
        throw error;
      }
    })().finally(() => installs.delete(id)));
  }
  return installs.get(id);
}

const serveEnv = (runtime) => ({
  ...process.env,
  PYTHONPATH: runtime.repo,
  ACESTEP_CHECKPOINTS_DIR: CHECKPOINTS(),
  HF_XET_HIGH_PERFORMANCE: '1',
  ...(runtime.vendor === 'amd' ? { HARN_ROCM: '1' } : {}),
});
function runServe(runtime, args, onLog) {
  return new Promise((resolve, reject) => {
    const proc = spawn(path.join(runtime.venv, 'bin', 'python'), ['-u', path.join(MUSIC_ASSETS, 'serve.py'), ...args], { cwd: runtime.repo, env: serveEnv(runtime), stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (chunk) => { tail = (tail + chunk).slice(-4000); onLog(String(chunk)); };
    proc.stdout.on('data', keep);
    proc.stderr.on('data', keep);
    proc.on('error', reject);
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Téléchargement des poids arrêté (code ${code}) : ${tail.trim().split('\n').pop()?.slice(0, 300) ?? ''}`))));
  });
}

// Les composants qu'aucun autre modèle installé n'utilise partent avec lui.
export async function deleteMusicModel(id) {
  const model = musicModelById(id);
  if (!model) throw failure(404, 'Modèle de musique inconnu');
  if (installs.has(id)) throw failure(409, 'Installation en cours');
  if (running === id) await stopMusic({ restore: false });
  const kept = new Set(installedModels().filter((m) => m.id !== id).flatMap(componentsOf));
  for (const component of componentsOf(model)) if (!kept.has(component)) await rm(path.join(CHECKPOINTS(), component), { recursive: true, force: true });
  update((s) => {
    if (s.music?.models) delete s.music.models[id];
    if (s.music?.selected === id) s.music.selected = null;
  });
}

export function selectMusicModel(id) {
  if (!installedHere(id)) throw failure(404, 'Ce modèle de musique n’est pas installé');
  patch({ selected: id });
}
// Le modèle d'une demande : celui demandé, sinon le choisi, sinon le premier installé.
function pickModel(requested) {
  if (requested) {
    if (!musicModelById(requested)) throw failure(404, `Modèle de musique inconnu : ${requested}. Connus : ${MUSIC_MODELS.map((m) => m.id).join(', ')}`);
    if (!installedHere(requested)) throw failure(409, `${musicModelById(requested).name} n’est pas installé ici`);
    return requested;
  }
  const ready = installedModels();
  return ready.find((m) => m.id === musicState().selected)?.id ?? ready[0]?.id ?? null;
}

// ── Marche et arrêt ──
let child = null;
let running = null;
let starting = null;
let idleTimer = null;
let generating = 0;
let textToRestore = null;
const healthy = () => fetch(`http://127.0.0.1:${PORTS.music}/health`).then((r) => r.ok, () => false);
function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (generating) touch(); else stopMusic().catch(() => {}); }, IDLE_MS);
  idleTimer.unref?.();
}

async function ensureStarted(id) {
  const ready = () => child && running === id && musicState().status === 'ready';
  if (ready()) return touch();
  while (starting) await starting.catch(() => {});
  if (ready()) return touch();
  starting = withGpu(`music:${id}`, () => launch(id)).finally(() => { starting = null; });
  return starting;
}
export const startMusic = ({ model = null } = {}) => {
  const id = pickModel(model);
  if (!id) throw failure(409, musicHere() ? 'Aucun modèle de musique installé : la vue Modèles en propose' : NO_MUSIC_HERE);
  return ensureStarted(id);
};

async function launch(id) {
  const runtime = engine();
  const model = musicModelById(id);
  if (child) await stopMusic({ restore: false });
  patch({ status: 'starting', running: id, since: Date.now(), error: null });
  running = id;
  try {
    // Une réponse en cours se termine d'abord, comme pour une image ; puis la carte se vide de
    // ce qui ne laisse pas la place.
    let gpu = await sampleGpu();
    if (gpu && gpu.freeMiB < model.needMiB) {
      for (let waited = 0; getLive().request && waited < 120_000; waited += 500) await new Promise((resolve) => setTimeout(resolve, 500));
      const loaded = Object.entries(getState().engines ?? {}).filter(([, e]) => ['ready', 'loading'].includes(e.status)).map(([engineId]) => engineId);
      if (loaded.length) textToRestore = loaded;
      await stopEngine();
      await releaseGpu('music');
      gpu = await sampleGpu();
      if (gpu && gpu.freeMiB < model.needMiB) await stopVoice();
      gpu = await sampleGpu();
      if (gpu && gpu.freeMiB < model.needMiB) throw failure(409, `La carte graphique n’a pas la place pour ${model.name} (${Math.round(gpu.freeMiB / 1024)} Go libres, ~${Math.round(model.needMiB / 1024)} Go nécessaires)`);
    }
    await mkdir(DIRS.logs, { recursive: true });
    const args = ['-u', path.join(MUSIC_ASSETS, 'serve.py'), 'serve', '--port', String(PORTS.music), '--repo', runtime.repo, '--turbo', model.turbo, '--base', model.base ?? '', '--lm', model.lm];
    const log = createWriteStream(path.join(DIRS.logs, 'music.log'), { flags: 'w' });
    log.write(`# ${new Date().toISOString()}\n# python ${args.join(' ')}\n\n`);
    const proc = spawn(path.join(runtime.venv, 'bin', 'python'), args, { cwd: runtime.repo, env: { ...serveEnv(runtime), HF_HUB_OFFLINE: '1' }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    spareRuntime(runtime.dir, true);
    child = proc;
    proc.stdout.pipe(log, { end: false });
    proc.stderr.pipe(log, { end: false });
    let tail = '';
    const keep = (chunk) => { tail = (tail + chunk).slice(-8000); };
    proc.stdout.on('data', keep);
    proc.stderr.on('data', keep);
    let exited = false;
    proc.on('exit', (code) => {
      exited = true;
      if (child === proc) {
        child = null;
        running = null;
        holdGpu('music', null);
        spareRuntime(runtime.dir, false);
        if (musicState().status === 'ready') patch({ status: 'stopped', running: null, error: `La musique s’est arrêtée (code ${code})` });
      }
    });
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (!(await healthy())) {
      if (exited || Date.now() > deadline) {
        await killTree(proc.pid);
        const reason = tail.split('\n').filter((line) => /Error|error:|out of memory/.test(line)).pop()?.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(0, 300);
        throw new Error(`${model.name} n’a pas démarré${reason ? ` : ${reason}` : ' (voir data/logs/music.log)'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    holdGpu('music', () => stopMusic({ restore: false }));
    patch({ status: 'ready', readyAt: Date.now() });
    touch();
  } catch (error) {
    if (!child) running = null;
    patch({ status: 'error', running: child ? id : null, error: error.message });
    throw error;
  }
}

// restore : le modèle de texte déchargé pour la musique revient (arrêt de lui-même, ou depuis la
// vue). Pas quand un autre prend la carte : il la veut pour lui.
export async function stopMusic({ restore = true } = {}) {
  clearTimeout(idleTimer);
  holdGpu('music', null);
  const proc = child;
  const back = textToRestore;
  textToRestore = null;
  if (proc) {
    child = null;
    running = null;
    await killTree(proc.pid);
    const runtime = engine();
    if (runtime) spareRuntime(runtime.dir, false);
    patch({ status: 'stopped', running: null });
  }
  if (restore && back?.length) (async () => { for (const id of back) await activate(id).catch(() => {}); })();
}

// ── Générer ──
// L'audio source (base64 ou data URL) écrit dans un fichier temporaire, le temps de la demande.
const EXT_OF_MIME = { 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/opus': 'ogg' };
async function writeSource(value, format) {
  const text = String(value ?? '');
  const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(text);
  const ext = m ? EXT_OF_MIME[m[1].toLowerCase()] : ({ flac: 'flac', wav: 'wav', mp3: 'mp3', ogg: 'ogg', opus: 'ogg' })[String(format ?? '').toLowerCase()];
  if (!ext) throw failure(400, 'src_audio : data URL audio (FLAC, WAV, MP3, Ogg), ou base64 avec src_format');
  const bytes = Buffer.from(m ? m[2] : text, 'base64');
  if (bytes.length < 1000) throw failure(400, 'src_audio vide ou illisible');
  if (bytes.length > MAX_SRC_BYTES) throw failure(400, 'src_audio limité à 100 Mo');
  const dir = path.join(DIRS.data, 'music-tmp');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `src-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  await writeFile(file, bytes);
  return file;
}
// Un morceau déjà rangé dans le dossier de la musique, désigné par son nom (src_name).
const NAME = /^[\w.-]+\.(flac|mp3|wav|opus)$/;
async function existingSource(name) {
  if (!NAME.test(String(name))) throw failure(400, 'src_name : le nom d’un morceau du dossier de la musique');
  const file = path.join(outputDir(), name);
  if (!(await stat(file).catch(() => null))?.isFile()) throw failure(404, `Morceau introuvable : ${name}`);
  return file;
}

// body : la demande d'une application (music-models.mjs, musicRequest). who : qui la fait.
export async function generateMusic(body = {}, { who = 'api' } = {}) {
  if (!musicHere()) throw failure(409, NO_MUSIC_HERE);
  const id = pickModel(body.model ?? null);
  if (!id) throw failure(409, 'Aucun modèle de musique installé : l’utilisateur en installe un dans Harn, vue Modèles, onglet Musique');
  const model = musicModelById(id);
  const task = body.task ?? 'text2music';
  if (BASE_TASKS.has(task) && !model.base) throw failure(400, `${model.name} n’a pas de modèle de base : la tâche ${task} lui est impossible`);
  const dir = await ensureOutput();
  const temp = body.src_audio ? await writeSource(body.src_audio, body.src_format) : null;
  try {
    const src = temp ?? (body.src_name ? await existingSource(body.src_name) : null);
    const request = musicRequest(body, { src });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const work = path.join(dir, `.harn-${stamp}-${Math.random().toString(36).slice(2, 8)}`);
    await mkdir(work, { recursive: true });
    generating += 1;
    let answer;
    try {
      answer = await withGpu(`music:${id}`, async () => {
        await ensureStarted(id);
        update((s) => { s.music.job = { model: id, who, task, caption: request.caption.slice(0, 200), startedAt: Date.now() }; });
        const res = await fetch(`http://127.0.0.1:${PORTS.music}/generate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...request, out_dir: work }),
          signal: AbortSignal.timeout(GENERATE_TIMEOUT_MS),
        }).catch((error) => { throw new Error(`Le serveur de musique ne répond pas : ${error.message}`); });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw failure(res.status === 400 ? 400 : 500, `ACE-Step : ${data.error ?? res.status}`);
        return data;
      });
    } finally {
      generating -= 1;
      update((s) => { if (s.music) s.music.job = null; });
      touch();
    }
    // Rangé sous un nom lisible : date, tâche (et piste), graine.
    const label = [stamp, task, request.track].filter(Boolean).join('-');
    let name = `${label}-${answer.seed ?? 'x'}.${request.format}`;
    for (let n = 2; existsSync(path.join(dir, name)); n += 1) name = `${label}-${answer.seed ?? 'x'}-${n}.${request.format}`;
    const file = path.join(dir, name);
    await rename(answer.file, file);
    await rm(work, { recursive: true, force: true });
    const { src_audio: _src, ...asked } = request;
    const record = {
      name, model: id, task, who, createdAt: new Date().toISOString(), seconds: answer.seconds, seed: answer.seed, dit: answer.dit,
      request: { ...asked, src_name: body.src_name ?? (temp ? '(audio envoyé)' : null) }, metas: answer.metas,
    };
    await writeFile(file.replace(/\.[^.]+$/, '.json'), `${JSON.stringify(record, null, 2)}\n`);
    patchModel(id, { lastSeconds: answer.seconds });
    return { ...record, file, mime: AUDIO_FORMATS[request.format] };
  } finally {
    if (temp) await rm(temp, { force: true });
  }
}

// Les derniers morceaux du dossier, d'après leurs .json : pour la vue et les applications.
export async function listMusic({ limit = 30 } = {}) {
  const dir = outputDir();
  const names = (await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).sort().reverse().slice(0, limit);
  const out = [];
  for (const n of names) {
    const record = JSON.parse(await readFile(path.join(dir, n), 'utf8').catch(() => 'null'));
    if (record?.name && existsSync(path.join(dir, record.name))) out.push(record);
  }
  return out;
}
export async function musicFile(name) {
  const file = await existingSource(name);
  const ext = path.extname(name).slice(1);
  return { file, mime: AUDIO_FORMATS[ext] ?? 'application/octet-stream', bytes: await readFile(file) };
}

// ── Ce que voit l'interface ──
export function musicReport() {
  const vram = getState().hardware?.primary?.vramMiB ?? 0;
  const m = musicState();
  return {
    canInstall: musicHere(),
    status: m.status ?? 'stopped',
    running: m.running ?? null,
    error: m.error ?? null,
    job: m.job ?? null,
    selected: installedModels().find((x) => x.id === m.selected)?.id ?? installedModels()[0]?.id ?? null,
    outputDir: outputDir(),
    tracks: TRACKS,
    models: MUSIC_MODELS.map((model) => {
      const entry = entryOf(model.id);
      return {
        id: model.id, name: model.name, tagline: model.tagline, license: model.license, repo: model.repo, gigabytes: model.gigabytes,
        needMiB: model.needMiB, measured: model.measured, fits: !vram || vram >= model.needMiB,
        installing: Boolean(entry.installing), detail: entry.detail ?? null, error: entry.error ?? null, installed: installedHere(model.id), lastSeconds: entry.lastSeconds ?? null,
      };
    }),
  };
}

// Au démarrage de Harn : le serveur d'avant a été repris avec les autres orphelins.
export function resetMusicState() {
  update((s) => {
    if (!s.music) return;
    s.music = { ...s.music, status: 'stopped', running: null, job: null };
    for (const [id, entry] of Object.entries(s.music.models ?? {})) if (entry.installing) s.music.models[id] = { ...entry, installing: false, detail: null };
  });
}
