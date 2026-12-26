import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { download, hashFile } from './download.mjs';
import { github } from './github.mjs';
import { SANDBOX_INSTALL, sandboxAvailable, sandboxed } from './sandbox.mjs';
import { linuxPython } from './hardware.mjs';
import { DIRS } from './paths.mjs';
import { getState, update } from './state.mjs';

// Version d'un moteur figé : celle du code, ou une plus récente que l'utilisateur a acceptée
// (engine-updates.mjs, state.enginePins). L'accord ne vaut que pour la version du code d'alors :
// quand le code monte lui-même de version, il reprend la main.
export const pinnedRef = (id, code) => {
  const pin = getState().enginePins?.[id];
  return pin?.code === code && pin.ref ? pin.ref : code;
};

const run = promisify(execFile);
// Une compilation de moteur prend tous les cœurs 10 à 20 minutes, souvent pendant un banc : en
// priorité basse, le bureau reste fluide (le processeur reste à 100 %, mais cède la main).
const niced = (command, args) => (LINUX ? { command: 'nice', args: ['-n', '15', command, ...args] } : { command, args });

// Deux sources de binaires llama.cpp : l'officiel (Qwen3.8, MTP, vision) et le fork Prism,
// seul à lire les packs ternaires de Bonsai. Même nommage d'assets, même installation.
const SOURCES = {
  llama: { repo: 'ggml-org/llama.cpp', tag: /^b\d+$/ },
  prism: { repo: 'PrismML-Eng/llama.cpp', tag: /^prism-/ },
};

// Motif de l'asset selon le système et le backend choisi par le planificateur. Sous Linux,
// l'officiel publie « ubuntu-… », Prism « linux-cuda-… » pour CUDA et « ubuntu-… » pour le reste.
const LINUX = process.platform === 'linux';
const ASSET = LINUX ? {
  cuda13: /-bin-(?:ubuntu|linux)-cuda-13\.\d+-x64\.tar\.gz$/,
  cuda12: /-bin-(?:ubuntu|linux)-cuda-12\.\d+-x64\.tar\.gz$/,
  vulkan: /-bin-ubuntu-vulkan-x64\.tar\.gz$/,
  cpu: /-bin-ubuntu-x64\.tar\.gz$/,
  hip: /-bin-ubuntu-rocm-[\d.]+-x64\.tar\.gz$/,
} : {
  cuda13: /-bin-win-cuda-13\.\d+-x64\.zip$/,
  cuda12: /-bin-win-cuda-12\.\d+-x64\.zip$/,
  vulkan: /-bin-win-vulkan-x64\.zip$/,
  cpu: /-bin-win-cpu-x64\.zip$/,
  // Radeon RDNA 3/4 sous Windows : build HIP officiel (« rocm ») ou Prism (« hip-radeon »).
  hip: /-bin-win-(rocm-[\d.]+|hip-radeon)-x64\.zip$/,
};
const PLATFORM_ASSET = LINUX ? /-bin-(?:ubuntu|linux)-.*x64\.tar\.gz$/ : /-bin-win-/;
// Les bibliothèques CUDA (cudart, cublas), livrées à part. Sous Linux, le build CUDA de Prism
// les embarque déjà ; l'officiel publie un « cudart-llama-<tag>-bin-ubuntu-cuda-… » par release.
const CUDART = LINUX
  ? { cuda13: /^cudart-llama-.*-bin-ubuntu-cuda-13\.\d+-x64\.tar\.gz$/, cuda12: /^cudart-llama-.*-bin-ubuntu-cuda-12\.\d+-x64\.tar\.gz$/ }
  : { cuda13: /^cudart-llama-bin-win-cuda-13\.\d+-x64\.zip$/, cuda12: /^cudart-llama-bin-win-cuda-12\.\d+-x64\.zip$/ };

// Plusieurs builds CUDA 12 possibles (Prism Linux : 12.4 et 12.8) : le plus récent.
const cudaOf = (name) => Number.parseFloat(name.match(/cuda-(\d+\.\d+)/)?.[1] ?? '0');
const newest = (assets) => [...assets].sort((a, b) => cudaOf(b.name) - cudaOf(a.name))[0];

// L'empreinte que GitHub calcule pour chaque fichier publié (« sha256:… »). Les releases d'avant
// mi-2025 n'en ont pas : le binaire est alors installé sans vérification, et l'état le note.
const assetSha = (asset) => (/^sha256:[0-9a-f]{64}$/i.test(asset.digest ?? '') ? asset.digest.slice(7).toLowerCase() : null);

export async function latestRelease(source) {
  const releases = await github(`/repos/${source.repo}/releases?per_page=15`);
  // Le dernier build qui publie vraiment des binaires pour ce système (certaines releases n'en ont pas).
  const release = releases.find((item) => source.tag.test(item.tag_name) && item.assets.some((asset) => PLATFORM_ASSET.test(asset.name)));
  if (!release) throw new Error(`Aucun binaire ${LINUX ? 'Linux' : 'Windows'} publié sur ${source.repo}`);
  return release;
}

// Extraction sans dépendance : tar.exe (bsdtar) est livré avec Windows 10 et 11, tar partout ailleurs. Chemin
// complet obligatoire : le tar GNU de Git, souvent premier dans le PATH, lit « C: » comme un
// hôte distant et ne sait pas ouvrir un zip.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
export async function extract(zip, target) {
  await mkdir(target, { recursive: true });
  await run(TAR, ['-xf', zip, '-C', target], { windowsHide: true, timeout: 300_000 });
}

// Les archives récentes rangent parfois tout dans un sous-dossier : on cherche llama-server.
async function findServerDir(root) {
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  if (await stat(path.join(root, exe)).catch(() => null)) return root;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const found = await findServerDir(path.join(root, entry.name)).catch(() => null);
      if (found) return found;
    }
  }
  return null;
}

// Sous Linux, les bibliothèques livrées avec le moteur (libggml-*, cudart, cublas) sont à côté
// de llama-server : on les rend visibles au chargeur, la machine n'a pas forcément CUDA.
// libs : bibliothèques d'un moteur qui ne sont pas à côté de llama-server (ROCm hors système).
export function engineEnv(dir, libs = []) {
  if (process.platform !== 'linux') return process.env;
  return { ...process.env, LD_LIBRARY_PATH: [dir, ...libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') };
}

// Les cartes que ce build voit (« Vulkan1: AMD Radeon AI PRO R9700 (RADV GFX1201) (32624 MiB, … ») :
// une puce intégrée y figure aussi, avec la RAM pour mémoire. null si le build ne sait pas répondre.
// isolated : moteur non relu (PR, fork), qui ne tourne que dans la bulle, même pour lister les cartes.
export async function listDevices(serverPath, dir, { libs = [], isolated = false } = {}) {
  const boxed = isolated ? sandboxed(serverPath, ['--list-devices'], { readable: [dir, ...libs], gpu: true }) : { command: serverPath, args: ['--list-devices'] };
  const { stdout, stderr } = await run(boxed.command, boxed.args, { env: engineEnv(dir, libs), windowsHide: true, timeout: 30_000 }).catch((error) => error);
  const devices = [...`${stdout ?? ''}\n${stderr ?? ''}`.matchAll(/^\s+([A-Za-z]+\d+): (.+?) \((\d+) MiB/gm)].map(([, id, name, mib]) => ({ id, name, mib: Number(mib) }));
  return devices.length ? devices : null;
}

// refresh : passer à la dernière version publiée (une architecture récente l'exige). Les
// fichiers de l'ancienne restent dans leur dossier, rien n'est écrasé.
export async function installLlama(kind, backend, { refresh = false } = {}) {
  const runtimeId = `${kind}-${backend}`;
  const existing = getState().runtimes[runtimeId];
  const present = existing && await stat(existing.serverPath).catch(() => null);
  if (present && !refresh) return existing;

  const source = SOURCES[kind];
  const release = await latestRelease(source);
  if (present && existing.tag === release.tag_name) return existing;
  // « cudart-llama-bin-win-cuda-… » a le même suffixe que le moteur : on l'écarte ici.
  const asset = newest(release.assets.filter((item) => !item.name.startsWith('cudart-') && ASSET[backend].test(item.name)));
  if (!asset) throw new Error(`Pas de build ${backend} dans ${source.repo} ${release.tag_name}`);
  const target = path.join(DIRS.runtime, kind, `${release.tag_name}-${backend}`);

  const zip = await download({
    id: `runtime:${runtimeId}`,
    label: `Moteur ${kind === 'prism' ? 'llama.cpp Prism' : 'llama.cpp'} ${release.tag_name} (${backend})`,
    url: asset.browser_download_url,
    dest: path.join(DIRS.downloads, asset.name),
    expectedBytes: asset.size,
    sha256: assetSha(asset),
  });
  await extract(zip, target);

  // Les DLL CUDA (cudart, cublas) sont livrées à part : sans elles, llama-server ne démarre pas.
  if (CUDART[backend]) {
    const runtimeAsset = newest(release.assets.filter((item) => CUDART[backend].test(item.name)));
    if (runtimeAsset) {
      const cudart = await download({
        id: `runtime:${runtimeId}:cudart`,
        label: `Bibliothèques CUDA (${runtimeAsset.name.match(/cuda-[\d.]+/)?.[0]})`,
        url: runtimeAsset.browser_download_url,
        dest: path.join(DIRS.downloads, runtimeAsset.name),
        expectedBytes: runtimeAsset.size,
        sha256: assetSha(runtimeAsset),
      });
      const serverDir = (await findServerDir(target)) ?? target;
      await extract(cudart, serverDir);
      // L'archive Linux range ses bibliothèques dans un dossier à son nom : on les remonte à côté
      // de llama-server, là où le chargeur les cherche.
      const nested = path.join(serverDir, runtimeAsset.name.replace(/\.(zip|tar\.gz)$/, ''));
      for (const name of await readdir(nested).catch(() => [])) await rename(path.join(nested, name), path.join(serverDir, name));
      await rm(nested, { recursive: true, force: true });
    }
  }

  const serverDir = await findServerDir(target);
  if (!serverDir) throw new Error('llama-server introuvable dans l’archive');
  const serverPath = path.join(serverDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server');
  const { stdout, stderr } = await run(serverPath, ['--version'], { env: engineEnv(serverDir), windowsHide: true, timeout: 30_000 }).catch((error) => error);
  const version = `${stdout ?? ''}${stderr ?? ''}`.match(/version:\s*(\S+)/)?.[1] ?? release.tag_name;
  const devices = await listDevices(serverPath, serverDir);
  const info = { kind, backend, tag: release.tag_name, version, dir: serverDir, serverPath, devices, verified: Boolean(assetSha(asset)), installedAt: new Date().toISOString() };
  update((s) => { s.runtimes[runtimeId] = info; });
  return info;
}

// ketch : recherche web, docs de librairies, code open source et extraction de pages, en un
// binaire Go sans clé API. pi s'en sert comme serveur MCP (voir pi.mjs).
export async function installKetch() {
  const existing = getState().ketch;
  if (existing?.path && await stat(existing.path).catch(() => null)) return existing;
  const release = await github('/repos/1broseidon/ketch/releases/latest');
  const asset = release.assets.find((item) => (LINUX ? /linux_x86_64\.tar\.gz$/ : /windows_x86_64\.zip$/).test(item.name));
  if (!asset) throw new Error(`Pas de build ${LINUX ? 'Linux' : 'Windows'} de ketch`);
  const zip = await download({
    id: 'runtime:ketch',
    label: `Recherche web ketch ${release.tag_name}`,
    url: asset.browser_download_url,
    dest: path.join(DIRS.downloads, asset.name),
    expectedBytes: asset.size,
    sha256: assetSha(asset),
  });
  const dir = path.join(DIRS.runtime, 'ketch');
  await extract(zip, dir);
  const exe = path.join(dir, process.platform === 'win32' ? 'ketch.exe' : 'ketch');
  const { stdout } = await run(exe, ['version'], { windowsHide: true, timeout: 20_000 });
  const info = { path: exe, version: stdout.match(/v[\d.]+/)?.[0] ?? release.tag_name, installedAt: new Date().toISOString() };
  update((s) => { s.ketch = info; });
  return info;
}

// Moteurs compilés ici (llamAmpere, une PR llama.cpp, un fork) : pas de binaire publié pour cette
// machine, on compile un commit figé — même règle que Strata, un contenu précis plutôt qu'une
// branche qui bouge. Le dossier porte le nom de la fiche et de sa version : une compilation faite
// à la main au même endroit, au même commit, est reprise telle quelle.
async function builtCommit(dir) {
  for (const file of ['.harn-commit', path.join('.git', 'HEAD')]) {
    const text = await readFile(path.join(dir, file), 'utf8').catch(() => '');
    if (text.trim()) return text.trim();
  }
  return null;
}

function runLogged(command, args, options, onLog) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { maxBuffer: 256 * 1024 * 1024, ...options });
    child.stdout.on('data', (chunk) => onLog(String(chunk)));
    child.stderr.on('data', (chunk) => onLog(String(chunk)));
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} s’est arrêté (code ${code})`))));
  });
}

// sheet : { id, label, repo, ref (commit), version?, cudaArch } ; tools : hardware.buildTools.
export async function buildEngine(sheet, tools, onLog = () => {}) {
  const backend = `cuda${Number.parseInt(tools.nvcc, 10)}`;
  const runtimeId = `${sheet.id}-${backend}`;
  const existing = getState().runtimes[runtimeId];
  // Un mélange de PR ou des correctifs de Harn : l'identité du build les compte (harnPatches).
  const own = sheet.merges?.length || sheet.patches?.length ? await harnPatches(sheet) : { build: sheet.ref, dir: sheet.version ?? sheet.ref.slice(0, 12) };
  if ((existing?.build ?? existing?.commit) === own.build && (await stat(existing.serverPath).catch(() => null))) return existing;
  const repoDir = path.join(DIRS.runtime, sheet.id, own.dir);
  const buildDir = `build-sm${sheet.cudaArch}`;
  const binDir = path.join(repoDir, buildDir, 'bin');
  const serverPath = path.join(binDir, 'llama-server');
  const reuse = (await builtCommit(repoDir)) === own.build && (await stat(serverPath).catch(() => null));

  if (!reuse) {
    const archive = await download({
      id: `runtime:${sheet.id}`,
      label: `${sheet.label} (sources ${sheet.ref.slice(0, 7)})`,
      url: `https://github.com/${sheet.repo}/archive/${sheet.ref}.tar.gz`,
      dest: path.join(DIRS.downloads, `${sheet.id}-${sheet.ref.slice(0, 7)}.tar.gz`),
    });
    const parent = path.dirname(repoDir);
    // L'archive d'un commit se déplie dans <dépôt>-<commit>.
    const unpacked = path.join(parent, `${sheet.repo.split('/')[1]}-${sheet.ref}`);
    await rm(repoDir, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
    await extract(archive, parent);
    await rename(unpacked, repoDir);
    await applyMerges(sheet, repoDir, onLog);
    // git apply hors de tout dépôt (plafond posé au-dessus des sources) : il ne remonte pas jusqu'à
    // celui qui contiendrait runtime/, et patche simplement les fichiers du dossier.
    for (const file of own.files ?? []) {
      onLog(`Correctif de Harn : ${path.basename(file)}`);
      await runLogged('git', ['apply', file], { cwd: repoDir, env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(repoDir) } }, onLog);
    }
    // nvcc refuse un g++ trop récent : on lui passe celui que la détection a retenu, par son chemin.
    const hostCompiler = (await run('sh', ['-c', `command -v ${tools.hostCompiler}`])).stdout.trim();
    // Code non relu (fiche isolée) : compilé dans la bulle, sans réseau, ne voyant que ses sources.
    const step = (args, options) => {
      const boxed = sheet.isolated ? sandboxed('cmake', args, { writable: [repoDir], cwd: repoDir }) : { command: 'cmake', args };
      const { command, args: full } = niced(boxed.command, boxed.args);
      return runLogged(command, full, options, onLog);
    };
    onLog('Configuration (cmake)');
    await step(['-S', '.', '-B', buildDir, '-DCMAKE_BUILD_TYPE=Release', '-DGGML_CUDA=ON',
      `-DCMAKE_CUDA_ARCHITECTURES=${sheet.cudaArch}`, `-DCMAKE_CUDA_HOST_COMPILER=${hostCompiler}`,
      ...(tools.nvccPath ? [`-DCMAKE_CUDA_COMPILER=${tools.nvccPath}`] : []), '-DLLAMA_CURL=OFF',
      // Sans l'interface web (Harn lance --no-webui) : sinon llama-server la télécharge depuis Hugging
      // Face à la compilation, et llamAmpere v0.5 refuse le format récent du paquet (build en échec).
      '-DLLAMA_USE_PREBUILT_UI=OFF'], { cwd: repoDir });
    await step(['--build', buildDir, '-j', String(os.availableParallelism()), '--target', 'llama-server'], { cwd: repoDir, timeout: 90 * 60_000 });
    await writeFile(path.join(repoDir, '.harn-commit'), own.build);
  }

  const probe = sheet.isolated ? sandboxed(serverPath, ['--version'], { readable: [binDir] }) : { command: serverPath, args: ['--version'] };
  const { stdout, stderr } = await run(probe.command, probe.args, { env: engineEnv(binDir), timeout: 30_000 }).catch((error) => error);
  const version = `${stdout ?? ''}${stderr ?? ''}`.match(/version:\s*(\S+)/)?.[1];
  if (!version) throw new Error(`${sheet.label} compilé mais llama-server ne démarre pas`);
  const info = { kind: sheet.id, label: sheet.label, backend, tag: sheet.version ?? sheet.ref.slice(0, 7) + (own.files?.length ? '+harn' : '') + (sheet.merges?.length ? '+PR' : ''), commit: sheet.ref, build: own.build, version, dir: binDir, serverPath, verified: false, builtWith: `nvcc ${tools.nvcc}, ${tools.hostCompiler}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes[runtimeId] = info; });
  return info;
}

// ── RDNA Boosts : llama.cpp en HIP pour les Radeon RDNA4, compilé contre ROCm 10.1 ──────────
// Le fork de stew675 n'est pas un dépôt llama.cpp mais une série de correctifs (16 blocs) posée sur
// un commit d'upstream : on part de ce commit, on applique la série par git am et on vérifie que
// l'arbre obtenu est celui publié (release.json). Code non relu : compilé et lancé dans la bulle.
// ROCm 10.1 : l'archive TheRock d'AMD, dépliée dans runtime/rocm (aucun paquet, pilote noyau
// inchangé ; le ROCm 7.1 d'Ubuntu reste en place). R9700, Qwen3.8-27B Q4_K_M (2026-11-03) :
// génération MTP +10 % et lecture des prompts +37 % contre le même fork sur ROCm 7.1, et
// 66 → 81 tok/s pondérés (94 avec MTP adaptatif + n-gramme) contre llama.cpp Vulkan.
const ROCM = {
  version: '10.1.0',
  url: 'https://stable.repo.amd.com/rocm/core/tarball/therock-dist-linux-gfx120X-all-10.1.0.tar.gz',
  // AMD ne publie pas d'empreinte : celle de l'archive téléchargée le 2026-11-03 (2 610 141 883 octets).
  sha256: '985b0f082698629a62bfd1759f4874b58b6163edfdeee14cf529719c9761ddaf',
};
export const rocmDir = () => path.join(DIRS.runtime, 'rocm', ROCM.version);

async function ensureRocm(onLog) {
  const dir = rocmDir();
  if (await ready(dir)) return dir;
  const archive = await download({ id: `runtime:rocm-${ROCM.version}`, label: `ROCm ${ROCM.version} (TheRock, RDNA4)`, url: ROCM.url, dest: path.join(DIRS.downloads, path.basename(ROCM.url)), sha256: ROCM.sha256 });
  onLog(`Extraction de ROCm ${ROCM.version}`);
  await rm(dir, { recursive: true, force: true });
  await extract(archive, dir);
  await rm(archive, { force: true });
  await markReady(dir);
  return dir;
}

// Les puces RDNA4 : gfx1201 (Navi 48 : RX 9070, R9700, R9600D), gfx1200 (Navi 44 : RX 9060).
export const rdna4Target = (hardware) => (/9060/.test(hardware?.primary?.name ?? '') ? 'gfx1200' : 'gfx1201');

// Correctifs de Harn (src/assets/<fiche>/), posés après la série du fork et la vérification de son arbre.
// L'empreinte de leur contenu entre dans l'identité du build : un correctif modifié ou ajouté recompile,
// dans un dossier à part (l'ancien moteur reste utilisable tant que le nouveau n'est pas prêt).
const ENGINE_PATCHES = fileURLToPath(new URL('./assets/', import.meta.url));
async function harnPatches(sheet) {
  const files = (sheet.patches ?? []).map((name) => path.join(ENGINE_PATCHES, sheet.id, name));
  if (!files.length && !sheet.merges?.length) return { files, build: sheet.ref, dir: sheet.ref.slice(0, 12) };
  const hash = createHash('sha256');
  for (const file of files) hash.update(await readFile(file));
  // Les PR d'un mélange : leurs têtes figées entrent dans l'identité du build.
  for (const merge of sheet.merges ?? []) hash.update(`${merge.repo}#${merge.number}@${merge.base}...${merge.head}\n`);
  const short = hash.digest('hex').slice(0, 12);
  return { files, build: `${sheet.ref}+${short}`, dir: `${sheet.ref.slice(0, 12)}-${short}` };
}

// Moteur « mélange » (engines.mjs, requiredPrsEngine) : les diffs des PR, figés entre la base et la
// tête de chacune, posés dans l'ordre sur le commit déplié. git apply n'exécute rien : appliqué hors
// de la bulle, dans un dépôt créé pour l'occasion (le dossier runtime/ peut se trouver dans un autre
// dépôt git, dont git apply prendrait sinon la racine). Un diff qui ne s'applique pas arrête tout.
async function applyMerges(sheet, repoDir, onLog) {
  if (!sheet.merges?.length) return;
  const git = (args) => runLogged('git', ['-c', 'user.name=harn', '-c', 'user.email=harn@localhost', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repoDir, env: { ...process.env, GIT_COMMITTER_NAME: 'harn', GIT_COMMITTER_EMAIL: 'harn@localhost', GIT_CEILING_DIRECTORIES: path.dirname(repoDir) } }, onLog);
  await git(['init', '-q']);
  await git(['add', '-A', '-f']);
  await git(['commit', '-q', '-m', `llama.cpp ${sheet.ref}`]);
  for (const merge of sheet.merges) {
    const owner = merge.headRepo.split('/')[0];
    const file = await download({
      id: `runtime:${sheet.id}-pr-${merge.number}`, label: `${sheet.label} (diff ${merge.repo}#${merge.number})`,
      url: `https://github.com/${merge.repo}/compare/${merge.base}...${owner}:${merge.head}.diff`,
      dest: path.join(DIRS.downloads, `${sheet.id}-${merge.repo.split('/')[0]}-${merge.number}-${merge.head.slice(0, 7)}.diff`),
    });
    onLog(`PR ${merge.repo}#${merge.number} (${merge.head.slice(0, 7)})`);
    try {
      await git(['apply', file]);
    } catch {
      throw new Error(`${sheet.label} : la PR ${merge.repo}#${merge.number} ne s’applique pas sur llama.cpp ${sheet.ref.slice(0, 7)}`);
    }
    await git(['commit', '-q', '-a', '-m', `${merge.repo}#${merge.number}`]);
  }
}

// Deux sortes de sources :
// - une série de correctifs posée sur un commit de llama.cpp (RDNA Boosts) :
//   sheet = { id, label, repo, ref (commit des correctifs), base (commit llama.cpp), tree, patches? } ;
// - un fork ordinaire de llama.cpp, ajouté avec l'accord de l'utilisateur (PR, fork cité par la fiche
//   d'un modèle) : sheet = { id, label, repo, ref (commit) }, son archive dépliée telle quelle.
export async function buildHip(sheet, hardware, onLog = () => {}) {
  const runtimeId = `${sheet.id}-hip`;
  const existing = getState().runtimes[runtimeId];
  const own = await harnPatches(sheet);
  if ((existing?.build ?? existing?.commit) === own.build && (await stat(existing.serverPath).catch(() => null))) return existing;
  const rocm = await ensureRocm(onLog);
  const repoDir = path.join(DIRS.runtime, sheet.id, own.dir);
  const target = rdna4Target(hardware);
  const buildDir = `build-${target}`;
  const binDir = path.join(repoDir, buildDir, 'bin');
  const serverPath = path.join(binDir, 'llama-server');
  const libs = [path.join(rocm, 'lib')];

  if (!((await builtCommit(repoDir)) === own.build && (await stat(serverPath).catch(() => null)))) {
    const fetchSource = (repo, ref, what) => download({
      id: `runtime:${sheet.id}-${what}`, label: `${sheet.label} (${what} ${ref.slice(0, 7)})`,
      url: `https://github.com/${repo}/archive/${ref}.tar.gz`, dest: path.join(DIRS.downloads, `${sheet.id}-${what}-${ref.slice(0, 7)}.tar.gz`),
    });
    const parent = path.dirname(repoDir);
    if (!sheet.base) {
      const archive = await fetchSource(sheet.repo, sheet.ref, 'sources');
      const unpacked = path.join(parent, `${sheet.repo.split('/')[1]}-${sheet.ref}`);
      for (const dir of [repoDir, unpacked]) await rm(dir, { recursive: true, force: true });
      await extract(archive, parent);
      await rename(unpacked, repoDir);
      await applyMerges(sheet, repoDir, onLog);
    } else {
      const baseArchive = await fetchSource('ggml-org/llama.cpp', sheet.base, 'base');
      const patchArchive = await fetchSource(sheet.repo, sheet.ref, 'correctifs');
      const unpacked = path.join(parent, `llama.cpp-${sheet.base}`);
      const patchDir = path.join(parent, `${sheet.repo.split('/')[1]}-${sheet.ref}`);
      for (const dir of [repoDir, unpacked, patchDir]) await rm(dir, { recursive: true, force: true });
      await extract(baseArchive, parent);
      await extract(patchArchive, parent);
      await rename(unpacked, repoDir);
      // git am n'exécute rien : appliqué hors de la bulle, sur un dépôt créé pour l'occasion.
      const git = (args) => runLogged('git', ['-c', 'user.name=harn', '-c', 'user.email=harn@localhost', '-c', 'commit.gpgsign=false', ...args],
        { cwd: repoDir, env: { ...process.env, GIT_COMMITTER_NAME: 'harn', GIT_COMMITTER_EMAIL: 'harn@localhost' } }, onLog);
      await git(['init', '-q']);
      // -f : quelques fichiers suivis par llama.cpp tombent sous son propre .gitignore (build-*, *.log).
      await git(['add', '-A', '-f']);
      await git(['commit', '-q', '-m', `llama.cpp ${sheet.base}`]);
      const patches = (await readdir(path.join(patchDir, 'patches'))).filter((name) => /^\d{4}-.*\.patch$/.test(name)).sort();
      await git(['am', '-q', ...patches.map((name) => path.join(patchDir, 'patches', name))]);
      const tree = (await run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repoDir })).stdout.trim();
      if (tree !== sheet.tree) throw new Error(`${sheet.label} : les sources obtenues ne sont pas celles publiées (arbre ${tree.slice(0, 12)}, attendu ${sheet.tree.slice(0, 12)})`);
      await rm(patchDir, { recursive: true, force: true });
      for (const file of own.files) {
        onLog(`Correctif de Harn : ${path.basename(file)}`);
        await git(['apply', file]);
      }
    }
    // Le clang de ROCm range ses en-têtes après /usr/include : sans -isystem, ceux du ROCm de la
    // distribution (Ubuntu 26.04 : 7.1, dans /usr/include/hip) passent devant et la compilation échoue.
    const env = { ...process.env, PATH: `${path.join(rocm, 'bin')}:${path.join(rocm, 'llvm', 'bin')}:${process.env.PATH}`, ROCM_PATH: rocm, HIP_PATH: rocm, HIP_PLATFORM: 'amd' };
    const step = (args, options) => {
      const boxed = sandboxed('cmake', args, { writable: [repoDir], readable: [rocm], cwd: repoDir });
      const { command, args: full } = niced(boxed.command, boxed.args);
      return runLogged(command, full, { ...options, env }, onLog);
    };
    onLog(`Configuration (cmake, HIP ${target}, ROCm ${ROCM.version})`);
    await step(['-S', '.', '-B', buildDir, '-DCMAKE_BUILD_TYPE=Release', '-DGGML_HIP=ON', `-DGPU_TARGETS=${target}`, '-DLLAMA_CURL=OFF', '-DGGML_NATIVE=ON',
      // L'interface web précompilée se télécharge pendant la compilation : la bulle n'a pas de réseau,
      // et llama-server tourne ici sans elle (--no-webui).
      '-DLLAMA_USE_PREBUILT_UI=OFF',
      `-DCMAKE_HIP_COMPILER=${path.join(rocm, 'llvm', 'bin', 'clang++')}`, `-DCMAKE_HIP_COMPILER_ROCM_ROOT=${rocm}`, `-DCMAKE_PREFIX_PATH=${rocm}`,
      `-Dhip_DIR=${path.join(rocm, 'lib', 'cmake', 'hip')}`, `-DCMAKE_HIP_FLAGS=--rocm-path=${rocm} -isystem ${path.join(rocm, 'include')}`,
      `-DCMAKE_CXX_FLAGS=-isystem ${path.join(rocm, 'include')}`], { cwd: repoDir });
    await step(['--build', buildDir, '-j', String(os.availableParallelism()), '--target', 'llama-server'], { cwd: repoDir, timeout: 120 * 60_000 });
    await writeFile(path.join(repoDir, '.harn-commit'), own.build);
  }

  // Version et cartes relevées dans la bulle : ce binaire ne tourne jamais hors d'elle.
  const probe = async (args) => {
    const boxed = sandboxed(serverPath, args, { readable: [binDir, rocm], gpu: true });
    const { stdout, stderr } = await run(boxed.command, boxed.args, { env: engineEnv(binDir, libs), timeout: 60_000 }).catch((error) => error);
    return `${stdout ?? ''}\n${stderr ?? ''}`;
  };
  const version = (await probe(['--version'])).match(/version:\s*(\S+)/)?.[1];
  if (!version) throw new Error(`${sheet.label} compilé mais llama-server ne démarre pas`);
  const devices = [...(await probe(['--list-devices'])).matchAll(/^\s+([A-Za-z]+\d+): (.+?) \((\d+) MiB/gm)].map(([, id, name, mib]) => ({ id, name, mib: Number(mib) }));
  const info = { kind: sheet.id, label: sheet.label, backend: 'hip', tag: sheet.ref.slice(0, 7) + (own.files.length ? '+harn' : '') + (sheet.merges?.length ? '+PR' : ''), commit: sheet.ref, build: own.build, version, dir: binDir, serverPath, libs,
    devices: devices.length ? devices : null, verified: false, builtWith: `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes[runtimeId] = info; });
  return info;
}

// Strata : dépôt GitHub + son propre installeur, piloté sans questions (--yes). Il gère seul
// Python, son moteur et le téléchargement du modèle dans Strata-data.
// Version figée sur un commit : Harn exécute son code Python, il ne doit pas suivre la branche
// main les yeux fermés. Monter de version = changer ce commit après l'avoir relu et essayé.
// (Pas d'empreinte de l'archive : GitHub ne garantit pas qu'un zip régénéré reste identique ;
// l'identifiant de commit, lui, désigne un contenu unique.)
// v0.2.11 : moteur HIP pour les Radeon (gfx1100/1101/1200/1201), compilé par setup.sh avec la ROCm
// des wheels TheRock d'AMD posée dans son .venv (sans sudo).
// v0.2.21 (2026-11-25) : l'application vit dans terminal/ (setup.py, serve/, tools/, .venv, configs,
// depuis la 0.2.16), iq_pack lit les GGUF seul (plus de gguf-py de llama.cpp). R9700, Swift IQ2_XS,
// mêmes fichiers et même pack : code 136 → 144 tok/s, 28k 92 → 106, prompt 2 970 → 3 355 tok/s.
export const STRATA = { repo: 'Niko1221/Strata', code: '2af30ccaa0729177c4725ee2073f72bf550e2f86', get commit() { return pinnedRef('strata', this.code); } };
// Le commit déplié dans Strata-main : un autre (installation antérieure) est remplacé en entier.
const strataMark = (repoDir) => path.join(repoDir, '.harn-commit');
// Là où vivent setup.py, serve/, tools/, le .venv et les configs : terminal/ depuis la 0.2.16.
const strataApp = async (repoDir) => ((await stat(path.join(repoDir, 'terminal', 'setup.py')).catch(() => null)) ? path.join(repoDir, 'terminal') : repoDir);
const strataPython = (appDir) => (LINUX ? path.join(appDir, '.venv', 'bin', 'python') : path.join(appDir, '.venv', 'Scripts', 'python.exe'));

async function runStrataSetup(repoDir, appDir, model, contextSize, onLog, ggufDir) {
  const script = LINUX ? 'setup.sh' : 'START-HERE.bat';
  const args = [
    '--setup', '--family', model.strataFamily ?? 'swift', '--model', model.strataModel, '--context', String(contextSize),
    '--vision', 'cpu', '--data-dir', path.join(DIRS.models, 'strata-data'), '--yes', '--no-start', '--no-browser',
    // Fichiers déjà présents sur la machine : Strata les utilise au lieu de retélécharger 70 Go.
    ...(ggufDir ? ['--gguf-dir', ggufDir] : []),
  ];
  if (LINUX && !(await stat(strataPython(appDir)).catch(() => null)) && !(await linuxPython())?.ok) {
    throw new Error('Python 3.10+ avec venv manque : sudo apt install python3-venv (Ubuntu, Debian), puis relancer Harn');
  }
  onLog(`${script} ${args.join(' ')}`);
  await new Promise((resolve, reject) => {
    // Chemin complet : avec NoDefaultCurrentDirectoryInExePath (postes durcis), cmd ne lance
    // pas un script du dossier courant par son seul nom.
    const child = LINUX
      ? execFile('sh', [path.join(repoDir, script), ...args], { cwd: repoDir, maxBuffer: 64 * 1024 * 1024 })
      : execFile('cmd.exe', ['/c', path.join(repoDir, script), ...args], { cwd: repoDir, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    // Sans console, le « pause » de START-HERE.bat attendrait une touche pour toujours : on ferme son entrée.
    // (Sous Linux, setup.sh demande sudo seulement si Python 3.10+ avec venv manque : il échoue alors avec un message clair.)
    child.stdin.end();
    child.stdout.on('data', (chunk) => onLog(String(chunk)));
    child.stderr.on('data', (chunk) => onLog(String(chunk)));
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`L’installeur de Strata s’est arrêté (code ${code})`))));
  });
  // setup.py nomme sa config strata-<famille>-<taille>.json (en minuscules depuis la 0.2.16).
  const config = (await readdir(appDir)).find((name) => name.startsWith(`strata-${model.strataFamily ?? 'swift'}`) && name.endsWith('.json') && name.toLowerCase().includes(model.strataModel.toLowerCase()));
  if (!config) throw new Error('L’installeur de Strata n’a pas écrit de config pour ce modèle');
  const info = { kind: 'strata', commit: STRATA.commit, dir: appDir, config, python: strataPython(appDir), installedAt: new Date().toISOString() };
  update((s) => { s.runtimes[`strata-${model.strataModel}`] = info; });
  return info;
}

// others : les autres Flash-Next installés ({ model, context }), remis sur le nouveau Strata quand
// le commit change (leurs configs vivaient dans l'ancien dossier, remplacé en entier). Leurs poids
// et leurs packs restent dans models/strata-data : setup.py les retrouve sans rien retélécharger.
// beforeReplace : arrêter un moteur Strata qui tournerait encore depuis l'ancien dossier.
export async function installStrata(model, contextSize, onLog = () => {}, { ggufDir = null, others = [], beforeReplace = async () => {} } = {}) {
  const dir = path.join(DIRS.runtime, 'strata');
  const repoDir = path.join(dir, 'Strata-main');
  // Windows : START-HERE.bat ; Linux : setup.sh, mêmes options. Sous Linux, l'archive en .tar.gz :
  // le tar GNU ne sait pas ouvrir un zip.
  const script = LINUX ? 'setup.sh' : 'START-HERE.bat';
  const ext = LINUX ? 'tar.gz' : 'zip';
  const current = (await readFile(strataMark(repoDir), 'utf8').catch(() => '')).trim();
  const upgrade = current !== STRATA.commit || !(await stat(path.join(repoDir, script)).catch(() => null));
  // Les Flash-Next ajoutés (iq_pack) : leur premier fichier, lu dans leur config avant qu'elle parte.
  const packs = [];
  if (upgrade) {
    for (const { model: other, context } of others.filter((o) => o.model.strataPack)) {
      const runtime = getState().runtimes[`strata-${other.strataModel}`];
      const config = runtime && JSON.parse((await readFile(path.join(runtime.dir, runtime.config), 'utf8').catch(() => '{}')).replace(/^\uFEFF/, ''));
      const at = config?.args?.indexOf('--native') ?? -1;
      if (at >= 0) packs.push({ model: other, context, firstShard: config.args[at + 1] });
    }
    const zip = await download({
      id: 'runtime:strata',
      label: `Strata (runtime MoE, ${STRATA.commit.slice(0, 7)})`,
      url: `https://github.com/${STRATA.repo}/archive/${STRATA.commit}.${ext}`,
      dest: path.join(DIRS.downloads, `strata-${STRATA.commit.slice(0, 7)}.${ext}`),
    });
    await beforeReplace();
    // L'archive d'un commit se déplie dans Strata-<commit> : ramenée au nom attendu partout.
    const unpacked = path.join(dir, `Strata-${STRATA.commit}`);
    await rm(repoDir, { recursive: true, force: true });
    await rm(unpacked, { recursive: true, force: true });
    await extract(zip, dir);
    await rename(unpacked, repoDir);
    await writeFile(strataMark(repoDir), `${STRATA.commit}\n`);
  }
  const appDir = await strataApp(repoDir);
  const info = await runStrataSetup(repoDir, appDir, model, contextSize, onLog, ggufDir);
  if (upgrade) {
    for (const { model: other, context } of others.filter((o) => !o.model.strataPack && o.model.id !== model.id)) {
      onLog(`Strata ${STRATA.commit.slice(0, 7)} : remise en place de ${other.strataModel} (fichiers déjà là)`);
      await runStrataSetup(repoDir, appDir, other, context, onLog, null);
    }
    for (const { model: other, context, firstShard } of packs) {
      onLog(`Strata ${STRATA.commit.slice(0, 7)} : nouveau pack pour ${other.id}`);
      await installStrataPack(other, firstShard, context, onLog);
    }
  }
  return info;
}

// ── Strata pour un Flash-Next ajouté depuis Hugging Face ────────
// L'installeur de Strata ne connaît que ses propres familles. Pour un autre GGUF de la même
// architecture, son outil iq_pack prépare un « pack » à côté des fichiers d'origine (qui ne sont
// pas réécrits), et le moteur se lance avec une config calquée sur celle d'un modèle déjà installé.
// Il faut donc qu'un Strata tourne déjà ici : moteur, Python, tête MTP (docs/ORCA.md de Strata).
const STRATA_ARCH = 'qwen4exp';
// Avant la 0.2.16, iq_pack lisait les GGUF avec le gguf-py de llama.cpp ; depuis, avec le sien.
const ggufPy = (dir) => path.join(dir, 'third_party', 'llama.cpp', 'gguf-py');
const ggufEnv = async (dir) => ((await stat(ggufPy(dir)).catch(() => null)) ? { STRATA_GGUF_PY: ggufPy(dir) } : {});

export async function strataBase() {
  for (const runtime of Object.values(getState().runtimes ?? {})) {
    if (runtime?.kind !== 'strata' || runtime.pack) continue;
    const ready = await Promise.all([runtime.python, path.join(runtime.dir, runtime.config), path.join(runtime.dir, 'tools', 'iq_pack.py'), path.join(DIRS.models, 'strata-data', 'mtp', 'rt')].map((file) => stat(file).then(() => true, () => false)));
    if (ready.every(Boolean)) return runtime;
  }
  return null;
}
// Les règles de découpage que le tokeniseur de Strata connaît (strata_tokenizer.py, pre_tokenizer_kind ;
// vide = qwen35). Qwen4-35B-A3B (2026-12-04) est un qwen4exp, mais découpe avec « qwen4 » (qwen35 +
// ignore_merges) : iq_pack s'arrête dessus. Il va alors à llama.cpp (RDNA Boosts).
// Les découpages que Strata lit (strata_tokenizer.py), plus ceux qu'une version acceptée depuis a
// ajoutés (la veille les relève dans son code : engine-updates.mjs).
const strataReads = (pre) => !pre || ['qwen35', 'qwen2'].includes(pre) || String(pre).startsWith('deepseek')
  || Boolean(getState().enginePins?.strata?.code === STRATA.code && getState().enginePins.strata.reads?.includes(pre));
export const strataTakes = async (profile) => profile?.arch === STRATA_ARCH && strataReads(profile.tokenizerPre) && Boolean(await strataBase());

const setFlag = (args, flag, value) => { const copy = [...args]; const at = copy.indexOf(flag); if (at >= 0) copy[at + 1] = value; else copy.push(flag, value); return copy; };

// firstShard : le premier fichier du modèle, là où il est vraiment (les autres sont trouvés par leur nom).
export async function installStrataPack(model, firstShard, contextSize, onLog = () => {}) {
  const base = await strataBase();
  if (!base) throw new Error('Strata n’est pas installé sur cette machine : installez d’abord un Flash-Next du catalogue (il apporte le moteur et sa tête MTP)');
  const pack = path.join(DIRS.models, 'strata-data', 'packs', model.id);
  onLog(`iq_pack.py --gguf ${firstShard} --out ${pack} --compat-bf16`);
  await runLogged(base.python, [path.join('tools', 'iq_pack.py'), '--gguf', firstShard, '--out', pack, '--compat-bf16'], { cwd: base.dir, env: { ...process.env, ...(await ggufEnv(base.dir)) }, timeout: 60 * 60_000 }, onLog);
  if (!(await stat(path.join(pack, 'tokenizer', 'vocab.json')).catch(() => null))) throw new Error('Strata a préparé le modèle sans son tokenizer : ce fichier n’est pas pris en charge');

  const template = JSON.parse((await readFile(path.join(base.dir, base.config), 'utf8')).replace(/^\uFEFF/, ''));
  let args = template.args.filter((arg) => arg !== '--vision');
  // Le fichier porte aussi la table PLE (premier fragment), et son propre profil d'experts n'existe
  // pas : celui du modèle d'origine sert de point de départ au cache de la carte.
  for (const [flag, value] of [['--pack', pack], ['--native', firstShard], ['--ple-gguf', firstShard], ['--expert-profile', path.join(base.dir, 'data', 'expert-profile.bin')], ['--max-context', String(contextSize)]]) args = setFlag(args, flag, value);
  const name = `strata-pack-${model.id}.json`;
  const { vision, ...rest } = template;
  await writeFile(path.join(base.dir, name), JSON.stringify({ ...rest, args, tokenizer: path.join(pack, 'tokenizer'), model_name: model.id, log: path.join(base.dir, name.replace(/\.json$/, '.log')) }, null, 2));
  const info = { kind: 'strata', pack: true, commit: base.commit, dir: base.dir, config: name, python: base.python, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes[`strata-${model.strataModel}`] = info; });
  return info;
}

// ── HyperQwen : vLLM patché par syv-ai pour Qwen3.8-27B sur une carte de 24 Go ────────
// Même règle que Strata : un commit figé. On suit la voie sans Docker de son docs/install.md :
// venv Python 3.12 créé par uv, vLLM 0.31.0 et ses épingles, patchs, pthfa (KV int8 en contexte
// long), poids requantifiés, variante « fast ». Puis la variante française : le brouillon MTP ne
// propose que 40 960 tokens, et la liste livrée (danois, anglais, code) laisse ~20 % des tokens
// français hors de portée. Celle de src/assets, comptée sur Wikipédia FR/EN, du code et des
// réponses du modèle en français, les couvre à 99 % : +24 % de génération en français, anglais
// et code inchangés (RTX 3090). Le décodage spéculatif reste exact : les réponses ne changent pas.
// Chaque étape longue pose un marqueur .harn-ready : une installation interrompue reprend au
// début de l'étape, sur un dossier remis à zéro (les patchs ne s'appliquent qu'à un vLLM neuf).
const HYPERQWEN_COMMIT = 'ce9615c4f2309be727407918a6c979bd67968069';
const UV_VERSION = '0.13.0';
const HYPERQWEN_PIP = ['vllm==0.31.0', 'huggingface_hub', 'hf_transfer', 'ninja', 'flashinfer-cubin==0.7.0.post1', 'pandas',
  // Le compilateur CUDA tenu à la version du runtime (13.0) : sans ces épingles, pip prend un nvcc
  // plus récent et la compilation à la volée de FlashInfer échoue au premier démarrage.
  'nvidia-cuda-nvcc==13.0.88', 'nvidia-cuda-crt==13.0.88', 'nvidia-cuda-cccl==13.0.85', 'nvidia-nvvm==13.0.88'];
const HYPERQWEN_WEIGHTS = { repo: 'dbirks/Qwen3.8-27B-W4A16-AutoRound', dir: 'Qwen3.8-27B-W4A16-AutoRound' };
const DRAFT_VOCAB_FR = fileURLToPath(new URL('./assets/hyperqwen-draft-vocab-fr.json', import.meta.url));
// Les fichiers que build_draft_vocab.py réécrit : de vraies copies dans la variante française,
// le reste en liens physiques (pas 20 Go de plus sur le disque).
const DRAFT_REWRITES = new Set(['model_extra_tensors.safetensors', 'model.safetensors.index.json', 'mtp_draft_vocab_ids.pt', 'config.json']);
const ready = (dir) => stat(path.join(dir, '.harn-ready')).then(() => true, () => false);
const markReady = (dir) => writeFile(path.join(dir, '.harn-ready'), `${new Date().toISOString()}\n`);

// uv : celui de la machine s'il y en a un, sinon la version figée, vérifiée par son empreinte.
async function uvCommand() {
  for (const candidate of ['uv', path.join(os.homedir(), '.local', 'bin', 'uv')]) {
    if (await run(candidate, ['--version']).then(() => true, () => false)) return candidate;
  }
  const name = 'uv-x86_64-unknown-linux-gnu';
  const binary = path.join(DIRS.runtime, 'uv', name, 'uv');
  if (await stat(binary).catch(() => null)) return binary;
  const url = `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${name}.tar.gz`;
  const sha256 = (await fetch(`${url}.sha256`).then((r) => (r.ok ? r.text() : ''))).trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/i.test(sha256)) throw new Error(`Empreinte de uv ${UV_VERSION} introuvable : installation de HyperQwen arrêtée`);
  const archive = await download({ id: 'runtime:uv', label: `uv ${UV_VERSION}`, url, dest: path.join(DIRS.downloads, `${name}-${UV_VERSION}.tar.gz`), sha256 });
  await extract(archive, path.join(DIRS.runtime, 'uv'));
  return binary;
}

// CUDA 13.0 déclare rsqrt et rsqrtf sans noexcept, la glibc 2.41+ avec : toute compilation par le
// nvcc du venv échoue alors (pthfa, et FlashInfer au démarrage). On fait comme les CUDA suivants.
async function fixCudaMath(venv) {
  const file = path.join(venv, 'lib', 'python3.12', 'site-packages', 'nvidia', 'cu13', 'include', 'crt', 'math_functions.h');
  const text = await readFile(file, 'utf8');
  const fixed = text.replace(/\b(rsqrtf?)\((double|float) x\);/g, '$1($2 x) noexcept (true);');
  if (fixed !== text) await writeFile(file, fixed);
}

export async function installHyperQwen(onLog = () => {}) {
  if (!LINUX) throw new Error('HyperQwen n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'hyperqwen');
  const venv = path.join(dir, 'venv');
  const python = path.join(venv, 'bin', 'python');
  const step = (command, args, env = {}) => {
    onLog(`${path.basename(command)} ${args.join(' ')}`);
    return runLogged(command, args, { cwd: dir, timeout: 3 * 3600_000, env: { ...process.env, HF_XET_HIGH_PERFORMANCE: '1', ...env } }, onLog);
  };

  if (!(await stat(path.join(dir, 'single-user', 'start_qwen.sh')).catch(() => null))) {
    const archive = await download({
      id: 'runtime:hyperqwen',
      label: `HyperQwen (vLLM pour Qwen3.8-27B, ${HYPERQWEN_COMMIT.slice(0, 7)})`,
      url: `https://github.com/syv-ai/HyperQwen/archive/${HYPERQWEN_COMMIT}.tar.gz`,
      dest: path.join(DIRS.downloads, `hyperqwen-${HYPERQWEN_COMMIT.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(DIRS.runtime, `HyperQwen-${HYPERQWEN_COMMIT}`);
    await rm(unpacked, { recursive: true, force: true });
    await extract(archive, DIRS.runtime);
    await rm(dir, { recursive: true, force: true });
    await rename(unpacked, dir);
  }

  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    await step(uv, ['venv', '--python', '3.12', '--seed', 'venv']);
    await step(uv, ['pip', 'install', '--python', python, '--index-strategy', 'unsafe-best-match', '--extra-index-url', 'https://flashinfer.ai/whl/', ...HYPERQWEN_PIP]);
    await fixCudaMath(venv);
    await step('bash', ['patches/apply.sh', path.join(venv, 'lib', 'python3.12', 'site-packages', 'vllm')]);
    await step('bash', ['pthfa/install.sh']);
    await markReady(venv);
  }

  const weights = path.join(dir, 'models', HYPERQWEN_WEIGHTS.dir);
  if (!(await ready(weights))) {
    // La requantification réécrit les poids sur place : on repart toujours de fichiers neufs.
    await rm(weights, { recursive: true, force: true });
    await rm(`${weights}-fast`, { recursive: true, force: true });
    await step(path.join(venv, 'bin', 'hf'), ['download', HYPERQWEN_WEIGHTS.repo, '--local-dir', weights]);
    for (const script of ['quant_lm_head.py', 'quant_embed.py', 'quant_mtp.py']) await step(python, [path.join('prepare', script), weights]);
    await step(python, [path.join('prepare', 'build_draft_vocab.py'), weights, '--ids', path.join('prepare', 'draft_vocab_ids.json')]);
    await step(python, [path.join('prepare', 'fetch_fast_variant.py')]);
    await markReady(weights);
  }

  // Le drafter DFlash2 (W4A16, 1,2 Go), pour le second réglage du banc.
  const drafter = path.join(dir, 'models', 'Qwen3.8-27B-DFlash2-W4A16');
  if (!(await ready(drafter))) {
    await rm(drafter, { recursive: true, force: true });
    await step(python, [path.join('prepare', 'fetch_dflash2.py')]);
    await markReady(drafter);
  }

  const fast = `${weights}-fast`;
  const french = `${fast}-fr`;
  if (!(await ready(french))) {
    await rm(french, { recursive: true, force: true });
    await mkdir(french, { recursive: true });
    for (const entry of await readdir(fast, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name === '.harn-ready') continue;
      await (DRAFT_REWRITES.has(entry.name) ? copyFile : link)(path.join(fast, entry.name), path.join(french, entry.name));
    }
    await step(python, [path.join('prepare', 'build_draft_vocab.py'), french, '--ids', DRAFT_VOCAB_FR]);
    await markReady(french);
  }

  await step('bash', ['verify.sh', '--no-server']);
  const info = { kind: 'hyperqwen', commit: HYPERQWEN_COMMIT, dir, model: french, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes.hyperqwen = info; });
  return info;
}

// ── Radiance : vLLM pour les Radeon RDNA4 (vllm-radiance, deadcode) ─────────────────────
// Livré en image de conteneur (vLLM 0.30, ROCm 7.14, noyaux libr4d) : Harn passe par Podman, sans
// démon ni root. L'image est figée par son empreinte : les correctifs de src/assets/radiance
// remplacent deux de ses fichiers entiers et ne valent que pour elle. Les poids aussi sont figés,
// téléchargés par le hf de l'image (rien à installer sur la machine). Mesuré sur une R9700 32 Go :
// 120 tok/s pondérés à 128k, vision comprise (radiance-essai, 2026-11-03).
export const RADIANCE_IMAGE = 'docker.io/magiccodingman/vllm-radiance@sha256:b73bf3e41bc0a1cf7aaa5935bebe31123f549639e69b61a3ffa81acd5f7313e0';
const RADIANCE_IMAGE_ID = 'c8059c55c39c04f34dee5c6500e666d8fea6539a69d76d65c15f3d30852f2fea';
const RADIANCE_WEIGHTS = [
  { repo: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4', revision: '5233554c5fa56afda40150556b95573c2d7d29c0', dir: 'Qwen3.8-27B-Quark-AWQ-MXFP4' },
  { repo: 'tcclaviger/Qwen3.8-27B-DFlash2-FP8', revision: 'f02593d0ea2e3b7eedbb831fb26f465b1e6238bb', dir: 'Qwen3.8-27B-DFlash2-FP8' },
];
export const RADIANCE_ASSETS = fileURLToPath(new URL('./assets/radiance/', import.meta.url));

export async function installRadiance(onLog = () => {}) {
  if (!LINUX) throw new Error('Radiance n’est installé par Harn que sous Linux');
  if (!(await run('podman', ['--version']).then(() => true, () => false))) throw new Error('Radiance demande Podman : sudo apt install podman');
  const dir = path.join(DIRS.runtime, 'radiance');
  const step = (command, args) => {
    onLog(`${command} ${args.join(' ')}`);
    return runLogged(command, args, { cwd: dir, timeout: 3 * 3600_000 }, onLog);
  };
  await mkdir(path.join(dir, 'models'), { recursive: true });
  await mkdir(path.join(dir, 'cache'), { recursive: true });
  // ~10 Go : déjà là si l'image a servi ailleurs sur la machine. Une image chargée par podman load
  // a perdu l'empreinte du registre mais garde son identifiant (celui de sa configuration).
  const exists = (ref) => run('podman', ['image', 'exists', ref]).then(() => true, () => false);
  let image = RADIANCE_IMAGE;
  if (!(await exists(RADIANCE_IMAGE))) {
    if (await exists(RADIANCE_IMAGE_ID)) image = RADIANCE_IMAGE_ID;
    else await step('podman', ['pull', RADIANCE_IMAGE]);
  }
  // hf reprend un téléchargement interrompu et saute les fichiers déjà complets.
  for (const weights of RADIANCE_WEIGHTS) {
    const target = path.join(dir, 'models', weights.dir);
    if (await ready(target)) continue;
    await step('podman', ['run', '--rm', '-e', 'HF_XET_HIGH_PERFORMANCE=1', '-v', `${path.join(dir, 'models')}:/models`, '--entrypoint', '/opt/vllm/bin/hf',
      image, 'download', weights.repo, '--revision', weights.revision, '--local-dir', `/models/${weights.dir}`]);
    await markReady(target);
  }
  const info = { kind: 'radiance', image, dir, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes.radiance = info; });
  return info;
}

// ── Paiton (ElioVP) : vLLM 0.29 + ROCm 10, un greffon et des noyaux HIP pour la R9700 ──────────
// Une image par modèle et par version, figée par son empreinte : le moteur (greffon Apache-2.0,
// compilateur propriétaire), le brouillon DFlash et la liste des poids avec leurs empreintes. Les
// poids (format à eux, que seul Paiton charge) sont téléchargés par l'image elle-même
// (--download-only, chaque fichier vérifié) dans models/<id>, monté comme son dossier de cache :
// ils y côtoient les caches de compilation. Rien à compiler ni à installer sur la machine.
export const PAITON_IMAGES = {
  'qwen4-35b-a3b': {
    image: 'ghcr.io/eliovp/paiton-vllm-plugin@sha256:691e3974f1b1cb2952cd3e0027ccb7c999a5dc2ad03466efd2e1b37d4c14d0d6',
    tag: 'ghcr.io/eliovp/paiton-vllm-plugin:qwen4-35b-a3b-rocm10-vllm029-20261214-r2.4',
    release: 'r2.4',
  },
};
export const PAITON_ASSETS = fileURLToPath(new URL('./assets/paiton/', import.meta.url));

export async function installPaiton(model, onLog = () => {}) {
  if (!LINUX) throw new Error('Paiton n’est installé par Harn que sous Linux');
  if (!(await run('podman', ['--version']).then(() => true, () => false))) throw new Error('Paiton demande Podman : sudo apt install podman');
  const pinned = PAITON_IMAGES[model.paitonImage];
  if (!pinned) throw new Error(`Pas d’image Paiton pour ${model.id}`);
  // models/<id> : peut-être un lien vers un autre disque (storage.mjs), posé avant l'installeur.
  const dir = path.join(DIRS.models, model.id);
  await mkdir(dir, { recursive: true });
  const step = (command, args) => {
    onLog(`${command} ${args.join(' ')}`);
    return runLogged(command, args, { cwd: dir, timeout: 4 * 3600_000 }, onLog);
  };
  const exists = (ref) => run('podman', ['image', 'exists', ref]).then(() => true, () => false);
  // ~36 Go : déjà là si l'image a servi ailleurs sur la machine.
  if (!(await exists(pinned.image))) await step('podman', ['pull', pinned.image]);
  // Les poids : l'image reprend un téléchargement interrompu, puis vérifie chaque fichier (une seule
  // fois : son relevé d'empreintes reste dans le dossier).
  await step('podman', ['run', '--rm', '--security-opt', 'label=disable', '-e', 'HF_XET_HIGH_PERFORMANCE=1', '-v', `${await realpath(dir)}:/models/cache`,
    pinned.image, '--weights', model.paitonWeights, '--download-only']);
  const info = { kind: 'paiton', image: pinned.image, release: pinned.release, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes.paiton = info; });
  return info;
}

// ── Moteurs sur mesure (burnoutIA/moteurs) : Inkling 2 Mini, CUDA d'origine ou HIP ─────────
// strata-ink2 (Strata, MIT), porté sur RDNA4. Il décode Inkling ~2 fois plus vite que llama.cpp
// sur une R9700 (67 tok/s contre 33), parce qu'il fusionne les opérations de la boucle à trois
// passages : 7 265 noyaux par token chez llama.cpp, et la carte ne calcule que 40 % du temps.
// Sur une 3090, ses sources CUDA d'origine : 94 tok/s à 131k, 89 après 8k de prompt (llama.cpp : 54).
// La recette, les mesures et la validation contre llama.cpp sont dans le dépôt (inkling-2-mini.md).
// Commit figé, comme Strata : Harn compile ce contenu précis, dans la bulle, puis lance sa façade
// OpenAI (outils/serveur.py, avec tokenizers et jinja2 dans un venv à lui).
// La vision : l'encodeur de llama.cpp seul (inkling2-vision, build-vision.sh), sur les sources de
// llama.cpp au commit que le script fige (après #32217), téléchargées ici puisque la bulle n'a pas
// de réseau. En HIP sur la Radeon ; sur le processeur avec NVIDIA, où 131k laissent ~2 Go à la 3090.
export const INK2 = {
  repo: 'burnoutIA/moteurs',
  code: '5aad758222b14f40b8a3f8261d3a7747e856552d',
  get commit() { return pinnedRef('ink2', this.code); },
  pip: ['tokenizers==0.23.3', 'jinja2==3.1.6'],
  llamaCommit: 'c74c71a6f7a0b06df30f979520e5d9a86a4d60ad',
};
export async function installInk2(hardware, onLog = () => {}) {
  if (!LINUX) throw new Error('Le moteur sur mesure d’Inkling n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'ink2');
  const src = path.join(dir, `moteurs-${INK2.commit.slice(0, 12)}`);
  const work = path.join(src, 'inkling2');
  const engine = path.join(work, 'build', 'strata-ink2');
  const vision = path.join(work, 'build', 'inkling2-vision');
  // NVIDIA : les sources CUDA d'origine (amont/, inchangées) avec le correctif des images
  // (vision/ink2-images-cuda.patch, appliqué par build-cuda.sh), compilées par nvcc pour la carte.
  // Radeon : le portage HIP (src/), pour RDNA4.
  const nvidia = hardware?.primary?.vendor === 'nvidia';
  const target = nvidia ? `sm_${Math.round((hardware.primary.computeCapability ?? 8.6) * 10)}` : rdna4Target(hardware);
  const build = `${INK2.commit}@${target}`;
  const existing = getState().runtimes.ink2;
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  if (existing?.build === build && (await built(existing.engine)) && existing.vision && (await built(existing.vision)) && (await ready(existing.venv))) return existing;
  await mkdir(dir, { recursive: true });

  if (!((await builtCommit(work)) === build && (await built(engine)) && (await built(vision)))) {
    const archive = await download({
      id: 'runtime:ink2',
      label: `Moteur sur mesure d’Inkling (${INK2.repo} ${INK2.commit.slice(0, 7)})`,
      url: `https://github.com/${INK2.repo}/archive/${INK2.commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `moteurs-${INK2.commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, `moteurs-${INK2.commit}`);
    for (const target of [src, unpacked]) await rm(target, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    // Les sources de llama.cpp pour l'encodeur d'image, à côté du moteur (build/llama.cpp) :
    // build-vision.sh les prend telles quelles et y applique son correctif d'une ligne.
    const llamaArchive = await download({
      id: 'runtime:ink2-vision',
      label: `Sources de llama.cpp pour la vision d’Inkling (${INK2.llamaCommit.slice(0, 7)})`,
      url: `https://github.com/ggml-org/llama.cpp/archive/${INK2.llamaCommit}.tar.gz`,
      dest: path.join(DIRS.downloads, `llama.cpp-${INK2.llamaCommit.slice(0, 7)}.tar.gz`),
    });
    await mkdir(path.join(work, 'build'), { recursive: true });
    await extract(llamaArchive, path.join(work, 'build'));
    await rename(path.join(work, 'build', `llama.cpp-${INK2.llamaCommit}`), path.join(work, 'build', 'llama.cpp'));
    let rocm = null;
    if (nvidia) {
      // Dans la bulle, comme en HIP : nvcc (sous /usr, en lecture seule) écrit dans build/ et
      // dans le /tmp vide de la bulle. nvcc refuse un g++ trop récent : celui que la détection a
      // retenu (hardware.buildTools), par son chemin. ~10 s.
      const tools = hardware.buildTools ?? {};
      if (!tools.nvcc || !tools.hostCompiler) throw new Error('Il faut le toolkit CUDA (nvcc) et un g++ qu’il accepte');
      const which = async (name) => (await run('sh', ['-c', `command -v ${name}`])).stdout.trim();
      const nvcc = tools.nvccPath?.startsWith('/') ? tools.nvccPath : await which('nvcc');
      const hostCompiler = await which(tools.hostCompiler);
      const boxed = sandboxed('bash', ['build-cuda.sh'], { writable: [work], cwd: work });
      const { command, args } = niced(boxed.command, boxed.args);
      onLog(`Compilation de strata-ink2 (CUDA ${target}, nvcc ${tools.nvcc}), dans la bulle`);
      await runLogged(command, args, { cwd: work, timeout: 30 * 60_000, env: { ...process.env, NVCC: nvcc, CXX: hostCompiler, CUDA_ARCH: target.slice(3) } }, onLog);
    } else {
      rocm = await ensureRocm(onLog);
      // Dans la bulle : le système en lecture seule, ROCm en lecture, le seul dossier du moteur en
      // écriture, sans réseau. build.sh appelle hipcc de ROCm (voir son en-tête pour les en-têtes hip/).
      const boxed = sandboxed('bash', ['build.sh'], { writable: [work], readable: [rocm], cwd: work });
      const { command, args } = niced(boxed.command, boxed.args);
      onLog(`Compilation de strata-ink2 (HIP ${target}, ROCm ${ROCM.version}), dans la bulle`);
      await runLogged(command, args, { cwd: work, timeout: 30 * 60_000, env: { ...process.env, ROCM: rocm, GPU_TARGET: target } }, onLog);
    }
    if (!(await built(engine))) throw new Error('strata-ink2 : la compilation n’a pas produit le moteur');
    // L'encodeur d'image : cmake et g++ du système, dans la bulle aussi. HIP : ~5 min (les noyaux
    // de ggml pour la carte) ; processeur : ~2 min.
    if (hardware.buildTools && !hardware.buildTools.cmake) throw new Error('La vision d’Inkling se compile avec cmake : sudo apt install cmake');
    const boxed = sandboxed('bash', ['build-vision.sh'], { writable: [work], readable: rocm ? [rocm] : [], cwd: work });
    const { command, args } = niced(boxed.command, boxed.args);
    onLog(`Compilation de l’encodeur d’image (llama.cpp ${INK2.llamaCommit.slice(0, 7)}, ${nvidia ? 'processeur' : `HIP ${target}`}), dans la bulle`);
    await runLogged(command, args, { cwd: work, timeout: 60 * 60_000,
      env: { ...process.env, VISION_BACKEND: nvidia ? 'cpu' : 'hip', ...(rocm ? { ROCM: rocm, GPU_TARGET: target } : {}) } }, onLog);
    if (!(await built(vision))) throw new Error('inkling2-vision : la compilation n’a pas produit l’encodeur d’image');
    await writeFile(path.join(work, '.harn-commit'), build);
  }

  // La façade lit le gabarit de chat et le tokenizer : tokenizers et jinja2, versions figées.
  const venv = path.join(dir, 'venv');
  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    const step = (args) => { onLog(`uv ${args.join(' ')}`); return runLogged(uv, args, { cwd: dir, timeout: 30 * 60_000 }, onLog); };
    await step(['venv', '--python', '3.12', venv]);
    await step(['pip', 'install', '--python', path.join(venv, 'bin', 'python'), ...INK2.pip]);
    await markReady(venv);
  }
  // visionCpu : l'encodeur tourne sur le processeur (NVIDIA), plafonné à 1 024 vecteurs par image
  // (2000 x 2000 : 20 s sans plafond, 5 s avec, sur 16 fils).
  const info = { kind: 'ink2', commit: INK2.commit, build, dir: work, engine, vision, visionCpu: nvidia, venv, python: path.join(venv, 'bin', 'python'),
    server: path.join(work, 'outils', 'serveur.py'), builtWith: nvidia ? `nvcc ${hardware.buildTools?.nvcc}, ${target}` : `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes.ink2 = info; });
  return info;
}

// ── LFM3 1.7B (QAD Q4_0) : moteur écrit de zéro (burnoutIA/moteurs, lfm3/), une source CUDA et HIP ──
// Le décodage en 112 noyaux par token (llama.cpp : 381) : Q4_0 réorganisé, normes et convolution
// fusionnées dans les produits matrice-vecteur, arg-max sur la carte. Le préremplissage par paquets
// sur hipBLAS / cuBLAS (copie fp16 des poids, +3 Go) et une attention WMMA. R9700 ~395 tok/s, 3090
// 514 (llama.cpp : 279 et 366). La recette, la validation et les mesures : lfm3-1.7b.md du dépôt.
// Commit figé, compilé dans la bulle ; la façade OpenAI (outils/serveur.py) dans un venv à lui.
export const LFM3 = {
  repo: 'burnoutIA/moteurs',
  code: 'ebce16bcadbfd46e86215137b2031e39eaea2e7c',
  get commit() { return pinnedRef('lfm3', this.code); },
  pip: ['tokenizers==0.23.3', 'jinja2==3.1.6'],
};
export async function installLfm3(hardware, onLog = () => {}) {
  if (!LINUX) throw new Error('Le moteur sur mesure de LFM3 n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'lfm3');
  const src = path.join(dir, `moteurs-${LFM3.commit.slice(0, 12)}`);
  const work = path.join(src, 'lfm3');
  const engine = path.join(work, 'build', 'lfm3-engine');
  const nvidia = hardware?.primary?.vendor === 'nvidia';
  const target = nvidia ? `sm_${Math.round((hardware.primary.computeCapability ?? 8.6) * 10)}` : rdna4Target(hardware);
  const build = `${LFM3.commit}@${target}`;
  const existing = getState().runtimes.lfm3;
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  if (existing?.build === build && (await built(existing.engine)) && (await ready(existing.venv))) return existing;
  await mkdir(dir, { recursive: true });

  if (!((await builtCommit(work)) === build && (await built(engine)))) {
    const archive = await download({
      id: 'runtime:lfm3',
      label: `Moteur sur mesure de LFM3 (${LFM3.repo} ${LFM3.commit.slice(0, 7)})`,
      url: `https://github.com/${LFM3.repo}/archive/${LFM3.commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `moteurs-${LFM3.commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, `moteurs-${LFM3.commit}`);
    for (const target of [src, unpacked]) await rm(target, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    if (nvidia) {
      // Comme strata-ink2 : nvcc et le g++ retenu par la détection, dans la bulle (~1 min, cuBLAS).
      const tools = hardware.buildTools ?? {};
      if (!tools.nvcc || !tools.hostCompiler) throw new Error('Il faut le toolkit CUDA (nvcc) et un g++ qu’il accepte');
      const which = async (name) => (await run('sh', ['-c', `command -v ${name}`])).stdout.trim();
      const nvcc = tools.nvccPath?.startsWith('/') ? tools.nvccPath : await which('nvcc');
      const hostCompiler = await which(tools.hostCompiler);
      const boxed = sandboxed('bash', ['build-cuda.sh'], { writable: [work], cwd: work });
      const { command, args } = niced(boxed.command, boxed.args);
      onLog(`Compilation de lfm3-engine (CUDA ${target}, nvcc ${tools.nvcc}), dans la bulle`);
      await runLogged(command, args, { cwd: work, timeout: 30 * 60_000, env: { ...process.env, NVCC: nvcc, CXX: hostCompiler, CUDA_ARCH: target.slice(3) } }, onLog);
    } else {
      // hipcc et hipBLAS du ROCm de Harn ; le moteur garde son chemin (rpath) vers ses bibliothèques.
      const rocm = await ensureRocm(onLog);
      const boxed = sandboxed('bash', ['build.sh'], { writable: [work], readable: [rocm], cwd: work });
      const { command, args } = niced(boxed.command, boxed.args);
      onLog(`Compilation de lfm3-engine (HIP ${target}, ROCm ${ROCM.version}), dans la bulle`);
      await runLogged(command, args, { cwd: work, timeout: 30 * 60_000, env: { ...process.env, ROCM: rocm, GPU_TARGET: target } }, onLog);
    }
    if (!(await built(engine))) throw new Error('lfm3-engine : la compilation n’a pas produit le moteur');
    await writeFile(path.join(work, '.harn-commit'), build);
  }

  const venv = path.join(dir, 'venv');
  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    const step = (args) => { onLog(`uv ${args.join(' ')}`); return runLogged(uv, args, { cwd: dir, timeout: 30 * 60_000 }, onLog); };
    await step(['venv', '--python', '3.12', venv]);
    await step(['pip', 'install', '--python', path.join(venv, 'bin', 'python'), ...LFM3.pip]);
    await markReady(venv);
  }
  const info = { kind: 'lfm3', commit: LFM3.commit, build, dir: work, engine, venv, python: path.join(venv, 'bin', 'python'),
    server: path.join(work, 'outils', 'serveur.py'), builtWith: nvidia ? `nvcc ${hardware.buildTools?.nvcc}, ${target}` : `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes.lfm3 = info; });
  return info;
}

// ── Strata pour Inkling 2 Mini : le moteur officiel strata-inkling et ses packs .strata ──
// Strata 0.2.21 (Niko1221/Strata, MIT) a un moteur à lui pour Inkling (engine/src/inkling2),
// CUDA et HIP, qui lit ses packs SQ (SF4 + MX8, DSpark embarqué) et l'encodeur d'image
// Vision.strata. Il se compile seul (ni ggml ni llama.cpp) : cmake, ~35 s en HIP, ~2 min en CUDA.
// Mesuré le 2026-11-25 contre ink2, mêmes prompts : R9700 SQ-10 sans brouillon 78 tok/s
// (ink2 65), 3090 SQ-20 84 sans brouillon (ink2 93) et 115 en code avec DSpark. Le
// préremplissage passe de ~500 à ~1 900 tok/s sur les deux cartes.
// Le serveur OpenAI est celui de Strata (terminal/serve/server.py, avec sa config JSON), dans un
// venv à lui (terminal/requirements.txt, versions figées par Strata). Commit figé, compilé dans
// la bulle ; le moteur tourne ensuite hors d'elle, lancé par server.py, comme pour le Flash-Next.
export const STRATA_INKLING = {
  repo: 'Niko1221/Strata',
  code: '2af30ccaa0729177c4725ee2073f72bf550e2f86',
  get commit() { return pinnedRef('strata-inkling', this.code); },
};
export async function installStrataInkling(hardware, onLog = () => {}) {
  if (!LINUX) throw new Error('Strata pour Inkling n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'strata-inkling');
  const src = path.join(dir, `Strata-${STRATA_INKLING.commit.slice(0, 12)}`);
  const nvidia = hardware?.primary?.vendor === 'nvidia';
  const target = nvidia ? `sm_${Math.round((hardware.primary.computeCapability ?? 8.6) * 10)}` : rdna4Target(hardware);
  const buildDir = path.join(src, 'engine', `build-inkling-${target}`);
  const engine = path.join(buildDir, 'src', 'inkling2', 'strata-inkling');
  const build = `${STRATA_INKLING.commit}@${target}`;
  const existing = getState().runtimes['strata-inkling'];
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  if (existing?.build === build && (await built(existing.engine)) && (await ready(existing.venv))) return existing;
  await mkdir(dir, { recursive: true });

  // NVIDIA : nvcc et le g++ que la détection a retenus (nvcc refuse un g++ trop récent), par leur chemin ;
  // cuBLAS et cudart du toolkit, si le chargeur du système ne les connaît pas.
  const tools = hardware?.buildTools ?? {};
  const which = async (name) => (await run('sh', ['-c', `command -v ${name}`])).stdout.trim();
  const nvcc = nvidia ? (tools.nvccPath?.startsWith('/') ? tools.nvccPath : await which('nvcc').catch(() => '')) : null;
  const libDirs = nvcc ? [path.join(path.dirname(path.dirname(nvcc)), 'lib64')] : [];
  if (!((await builtCommit(src)) === build && (await built(engine)))) {
    const archive = await download({
      id: 'runtime:strata-inkling',
      label: `Strata pour Inkling (${STRATA_INKLING.repo} ${STRATA_INKLING.commit.slice(0, 7)})`,
      url: `https://github.com/${STRATA_INKLING.repo}/archive/${STRATA_INKLING.commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `strata-${STRATA_INKLING.commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, `Strata-${STRATA_INKLING.commit}`);
    for (const target of [src, unpacked]) await rm(target, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    if (hardware.buildTools && !hardware.buildTools.cmake) throw new Error('Strata pour Inkling se compile avec cmake : sudo apt install cmake');
    const engineSrc = path.join(src, 'engine');
    const common = ['-S', engineSrc, '-B', buildDir, '-DCMAKE_BUILD_TYPE=Release', '-DSTRATA_BUILD_INKLING=ON', '-DSTRATA_BUILD_HY4=OFF', '-DSTRATA_BUILD_TESTS=OFF'];
    let rocm = null;
    let configure;
    let env = process.env;
    if (nvidia) {
      if (!tools.nvcc || !tools.hostCompiler || !nvcc) throw new Error('Il faut le toolkit CUDA (nvcc) et un g++ qu’il accepte');
      const hostCompiler = await which(tools.hostCompiler);
      configure = [...common, '-DSTRATA_ENABLE_CUDA=ON', '-DSTRATA_ENABLE_HIP=OFF', `-DCMAKE_CUDA_ARCHITECTURES=${target.slice(3)}`,
        `-DCMAKE_CUDA_COMPILER=${nvcc}`, `-DCMAKE_CUDA_HOST_COMPILER=${hostCompiler}`];
      env = { ...process.env, PATH: `${path.dirname(nvcc)}:${process.env.PATH}` };
      onLog(`Configuration de strata-inkling (CUDA ${target}, nvcc ${tools.nvcc}), dans la bulle`);
    } else {
      // Le ROCm de Harn ; le moteur garde son chemin (RUNPATH) vers ses bibliothèques. -isystem :
      // les en-têtes HIP de la distribution (/usr/include/hip) ne doivent pas passer devant.
      rocm = await ensureRocm(onLog);
      configure = [...common, '-DSTRATA_ENABLE_HIP=ON', '-DSTRATA_ENABLE_CUDA=OFF', `-DSTRATA_HIP_ARCHS=${target}`, `-DCMAKE_HIP_ARCHITECTURES=${target}`,
        `-DCMAKE_HIP_COMPILER=${path.join(rocm, 'llvm', 'bin', 'clang++')}`, `-DCMAKE_HIP_COMPILER_ROCM_ROOT=${rocm}`, `-DSTRATA_ROCM_PATH=${rocm}`, `-DCMAKE_PREFIX_PATH=${rocm}`,
        `-DCMAKE_HIP_FLAGS=-isystem ${path.join(rocm, 'include')} --rocm-path=${rocm} --rocm-device-lib-path=${path.join(rocm, 'amdgcn', 'bitcode')}`,
        `-DCMAKE_CXX_FLAGS=-isystem ${path.join(rocm, 'include')}`];
      env = { ...process.env, PATH: `${path.join(rocm, 'bin')}:${path.join(rocm, 'llvm', 'bin')}:${process.env.PATH}`, ROCM_PATH: rocm, HIP_PATH: rocm, HIP_PLATFORM: 'amd' };
      onLog(`Configuration de strata-inkling (HIP ${target}, ROCm ${ROCM.version}), dans la bulle`);
    }
    // Dans la bulle : le système en lecture seule, ROCm en lecture, les seules sources en écriture, sans réseau.
    const step = (args) => {
      const boxed = sandboxed('cmake', args, { writable: [src], readable: rocm ? [rocm] : [], cwd: src });
      const { command, args: full } = niced(boxed.command, boxed.args);
      return runLogged(command, full, { cwd: src, env, timeout: 60 * 60_000 }, onLog);
    };
    await step(configure);
    onLog('Compilation de strata-inkling');
    await step(['--build', buildDir, '--target', 'strata-inkling', '-j', String(os.availableParallelism())]);
    if (!(await built(engine))) throw new Error('strata-inkling : la compilation n’a pas produit le moteur');
    await writeFile(path.join(src, '.harn-commit'), build);
  }

  const venv = path.join(dir, 'venv');
  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    const step = (args) => { onLog(`uv ${args.join(' ')}`); return runLogged(uv, args, { cwd: dir, timeout: 30 * 60_000 }, onLog); };
    await step(['venv', '--python', '3.12', venv]);
    await step(['pip', 'install', '--python', path.join(venv, 'bin', 'python'), '-r', path.join(src, 'terminal', 'requirements.txt')]);
    await markReady(venv);
  }
  const info = { kind: 'strata-inkling', commit: STRATA_INKLING.commit, build, dir, src, engine, libDirs, venv, python: path.join(venv, 'bin', 'python'),
    server: path.join(src, 'terminal', 'serve', 'server.py'), backend: nvidia ? 'cuda' : 'hip',
    builtWith: nvidia ? `nvcc ${hardware.buildTools?.nvcc}, ${target}` : `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['strata-inkling'] = info; });
  return info;
}
// Le tokenizer que server.py lit (vocab.json, merges.txt, gabarit) : converti du tokenizer.json et
// du gabarit du modèle par l'outil de Strata (bibliothèque standard seule). Le même pour les packs.
export async function strataInklingTokenizer(runtime, tokenizerJson, template, onLog = () => {}) {
  const out = path.join(runtime.dir, 'tokenizer');
  if (await ready(out)) return out;
  await rm(out, { recursive: true, force: true });
  await runLogged(runtime.python, ['-I', path.join(runtime.src, 'terminal', 'tools', 'inkling_tokenizer.py'), '--hf-json', tokenizerJson, '--template', template, '--out', out],
    { cwd: runtime.dir, timeout: 5 * 60_000 }, onLog);
  await markReady(out);
  return out;
}

// ── Radiance natif : le moteur C++/HIP de StillDeadcode (Codeberg), pas l'image vLLM « radiance » ──
// Un serveur OpenAI à lui, ses noyaux RDNA4 (libr4d, gfx1200/gfx1201), ses architectures en
// greffons .so (arch/inkling2, arch/qwen4exp_fp8…) et ses conteneurs .rad.
// La version publiée 2.5.0 (tag v2.5.0), qui sert Inkling 2 Mini et Qwen4-35B-A3B, plus les six correctifs de
// Spizzerp (github.com/Spizzerp/qwen4-35b-a3b-r9700-radiance, 2026-12-05, src/assets/radiance-native) :
// - 0001-0003 : les formes rapides de la lecture hyper-connections à la largeur de Qwen4-35B (écrites pour
//   Qwen3.8-Flash-Next), pour 1 à 16 lignes (~6-8 % sur tout) ;
// - 0004-0006 : DFlash2 garde son bloc de 8 lignes sous une fenêtre de vérification de 16, et la recherche
//   de copies dans la conversation n'est prise que quand le brouillon est d'accord sur son premier token
//   (draft-hybrid-agree) : une modification qui recopie un fichier avance jusqu'à 16 tokens par pas.
// L'arbre obtenu est vérifié : celui que l'auteur a mesuré. R9700, Qwen4 IQ4R-V4 + DFlash2 (davetha),
// 2026-12-06, température 1, réflexion coupée : ~319 tok/s en code, ~199 en prose, prompt de 19k lu à
// ~9 600 tok/s ; IQ de Harn 124 (llama.cpp UD-Q5_K_XL : 103 tok/s au banc, IQ 124).
// Avant (2026-11-26) : la PR Tangenius/radiance#1 (d34cc35), dépôt disparu depuis.
// Compilé dans la bulle avec le ROCm de Harn : ni Docker ni réseau. Comme l'image officielle, le code
// processeur passe par le gcc du système (le clang de ROCm 10.1 refuse libref/ref_sample.cpp : OpenMP et
// liaisons structurées) et le code de la carte par le clang de ROCm. Les en-têtes de FFmpeg (libav*-dev)
// donnent le décodage des images ; sans eux le serveur ne lit que le texte. Les tests ne sont pas compilés.
export const RADIANCE_NATIVE = {
  repo: 'StillDeadcode/radiance',
  tag: 'v2.5.0',
  code: 'e96d7d3f0f510e583c915d0cf1e2752199064b24',
  get commit() { return pinnedRef('radiance-native', this.code); },
  // L'arbre git après les correctifs : celui mesuré (build.sh de Spizzerp).
  tree: '93a6857f2075b17b4bcb940f57b7b6681c920650',
  patches: [
    '0001-libr4d-hc_read-s-preloaded-prologue-and-one-grid-for.patch',
    '0002-libr4d-hc_read-decode-form-G-and-kernel-B3-at-n-2048.patch',
    '0003-libr4d-hc_read-decode-form-S-at-n-2048-9-to-16-rows-.patch',
    '0004-qwen4exp-DFlash2-s-trained-block-as-its-short-block-.patch',
    '0005-gdn_q-the-conv-recurrent-fold-on-the-steps-that-fit-.patch',
    '0006-sched-draft-hybrid-agree-N-the-hybrid-s-lookup-only-.patch',
  ],
  // Les architectures que les fiches de Harn chargent.
  archs: ['inkling2', 'qwen4exp_fp8'],
};
// Une fiche peut demander une autre version de Radiance (radianceBuild), installée à côté sans la toucher.
export const radianceRuntimeId = (model) => (model.radianceBuild ? `radiance-${model.radianceBuild}` : 'radiance-native');
const RADIANCE_NATIVE_ASSETS = fileURLToPath(new URL('./assets/radiance-native/', import.meta.url));
export const FFMPEG_DEV = ['libavformat-dev', 'libavcodec-dev', 'libavutil-dev', 'libswscale-dev', 'libswresample-dev'];
export async function installRadianceNative(hardware, onLog = () => {}) {
  if (!LINUX) throw new Error('Radiance n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'radiance-native');
  const commit = RADIANCE_NATIVE.commit;
  // Les correctifs ne valent que pour la version pour laquelle ils ont été écrits.
  const patched = commit === RADIANCE_NATIVE.code;
  const src = path.join(dir, `radiance-${commit.slice(0, 12)}${patched ? `-${RADIANCE_NATIVE.tree.slice(0, 8)}` : ''}`);
  const target = rdna4Target(hardware);
  const buildDir = path.join(src, `build-${target}`);
  const exe = path.join(buildDir, 'bin', 'radiance');
  const home = path.join(buildDir, 'radiance_home');
  const build = `${commit}${patched ? `+${RADIANCE_NATIVE.tree.slice(0, 12)}` : ''}@${target}`;
  const existing = getState().runtimes['radiance-native'];
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  if (existing?.build === build && (await built(existing.exe))) return existing;
  await mkdir(dir, { recursive: true });

  // FFmpeg : demandé avant de compiler, sinon le serveur refuserait chaque image sans le dire.
  const media = await run('pkg-config', ['--exists', 'libavformat', 'libavcodec', 'libavutil', 'libswscale', 'libswresample']).then(() => true, () => false);
  if (!media) throw new Error(`Radiance décode les images avec FFmpeg : sudo apt install ${FFMPEG_DEV.join(' ')}`);
  if (hardware.buildTools && !hardware.buildTools.cmake) throw new Error('Radiance se compile avec cmake : sudo apt install cmake');
  if (!((await builtCommit(src)) === build && (await built(exe)))) {
    const archive = await download({
      id: 'runtime:radiance-native',
      label: `Radiance (${RADIANCE_NATIVE.repo} ${patched ? RADIANCE_NATIVE.tag : commit.slice(0, 7)})`,
      url: `https://codeberg.org/${RADIANCE_NATIVE.repo}/archive/${commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `radiance-${commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, 'radiance');
    for (const folder of [src, unpacked]) await rm(folder, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    if (patched) {
      // git am n'exécute rien : appliqué hors de la bulle, sur un dépôt créé pour l'occasion.
      const git = (args) => runLogged('git', ['-c', 'user.name=harn', '-c', 'user.email=harn@localhost', '-c', 'commit.gpgsign=false', ...args],
        { cwd: src, env: { ...process.env, GIT_COMMITTER_NAME: 'harn', GIT_COMMITTER_EMAIL: 'harn@localhost' } }, onLog);
      await git(['init', '-q']);
      await git(['add', '-A', '-f']);
      await git(['commit', '-q', '-m', `radiance ${RADIANCE_NATIVE.tag}`]);
      onLog(`Correctifs de Spizzerp (${RADIANCE_NATIVE.patches.length})`);
      await git(['am', '-q', ...RADIANCE_NATIVE.patches.map((name) => path.join(RADIANCE_NATIVE_ASSETS, name))]);
      const tree = (await run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: src })).stdout.trim();
      if (tree !== RADIANCE_NATIVE.tree) throw new Error(`Radiance : les sources corrigées ne sont pas celles mesurées (arbre ${tree.slice(0, 12)}, attendu ${RADIANCE_NATIVE.tree.slice(0, 12)})`);
    }
    // 12 compilations à la fois au plus : au-delà, un fichier HIP de libr4d a été tué faute de mémoire
    // (R9700, 122 Go de RAM, 2026-12-06).
    await compileRadiance({ src, buildDir, target, jobs: 12 }, onLog);
    const plugins = await Promise.all(RADIANCE_NATIVE.archs.map((arch) => built(path.join(home, 'architectures', `${arch}.so`))));
    if (!(await built(exe)) || !plugins.every(Boolean)) throw new Error('Radiance : la compilation n’a pas produit le serveur et ses greffons');
    await writeFile(path.join(src, '.harn-commit'), build);
  }
  const info = { kind: 'radiance-native', commit, tag: patched ? RADIANCE_NATIVE.tag : null, build, dir, src, exe, home,
    builtWith: `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['radiance-native'] = info; });
  return info;
}
// Compile des sources de Radiance dans la bulle. targets : seulement ces cibles (tout sinon).
async function compileRadiance({ src, buildDir, target, jobs, targets = [], options = [] }, onLog) {
    // Le ROCm de Harn. -isystem : les en-têtes HIP de la distribution (/usr/include/hip, ROCm 7.1 sur
    // Ubuntu 26.04) passent sinon devant et ne compilent pas (__ocml_exp10_f32).
    const rocm = await ensureRocm(onLog);
    const clang = path.join(rocm, 'llvm', 'bin');
    const configure = ['-S', src, '-B', buildDir, '-DCMAKE_BUILD_TYPE=Release', `-DRAD_GPU_TARGETS=${target}`, '-DRAD_WITH_HIP=ON', '-DRAD_WITH_FFMPEG=ON', '-DRAD_BUILD_TESTS=OFF',
      '-DCMAKE_C_COMPILER=gcc', '-DCMAKE_CXX_COMPILER=g++', `-DCMAKE_HIP_COMPILER=${path.join(clang, 'clang++')}`, `-DCMAKE_HIP_COMPILER_ROCM_ROOT=${rocm}`,
      `-DCMAKE_HIP_FLAGS=--rocm-path=${rocm} -isystem ${path.join(rocm, 'include')}`, `-DCMAKE_CXX_FLAGS=-isystem ${path.join(rocm, 'include')}`, `-DCMAKE_PREFIX_PATH=${rocm}`, ...options];
    const env = { ...process.env, PATH: `${path.join(rocm, 'bin')}:${clang}:${process.env.PATH}`, ROCM_PATH: rocm, HIP_PATH: rocm, HIP_PLATFORM: 'amd' };
    // Dans la bulle : le système en lecture seule, ROCm en lecture, les seules sources en écriture, sans réseau.
    const step = (args) => {
      const boxed = sandboxed('cmake', args, { writable: [src], readable: [rocm], cwd: src });
      const { command, args: full } = niced(boxed.command, boxed.args);
      return runLogged(command, full, { cwd: src, env, timeout: 120 * 60_000 }, onLog);
    };
    onLog(`Configuration de Radiance (HIP ${target}, ROCm ${ROCM.version}), dans la bulle`);
    await step(configure);
    onLog('Compilation de Radiance : le serveur, les noyaux RDNA4 et les architectures (~15 min)');
    await step(['--build', buildDir, '-j', String(Math.min(jobs, os.availableParallelism())), ...(targets.length ? ['--target', ...targets] : [])]);
    return rocm;
}

// ── Radiance pour NemoChonk : la PR #1394 (hazyumps), pas encore fusionnée ──
// Une version à part (2.10.1 et l'architecture mistrallarge5), dans son propre dossier : celle d'Inkling et
// de Qwen4 reste la 2.5.0 corrigée. Figée à son commit et à son arbre git, compilée ET lancée dans la bulle
// (loading.mjs) tant que personne ne l'a fusionnée. À retirer quand une version publiée la contiendra.
export const RADIANCE_NEMOCHONK = {
  // Le dernier commit n'est que chez l'auteur de la PR : le dépôt principal, qui l'intègre à la main, ne l'a pas.
  repo: 'hazyumps/radiance', pr: 1394,
  commit: '8883f39bbb5f961594788899ed03bab6a591af1f',
  tree: 'f774d9d455fe932066bc0dcb6c101547f7e40fa3',
  // Le serveur, cette seule architecture, les noyaux, et l'outil qui fabrique le tronc en 8 bits.
  targets: ['radiance', 'mistrallarge5', 'libr4d', 'libavx', 'libgeneric', 'libquant', 'rad-sidecar'],
};
export const RADIANCE_NEMOCHONK_ASSETS = fileURLToPath(new URL('./assets/radiance-nemochonk/', import.meta.url));
// Le tronc en 8 bits, fabriqué à côté du conteneur.
export const nemochonkSidecar = (rad) => path.join(path.dirname(rad), 'sidecar', 'iq8r-tete.rad');
// Celui qu'un moteur installé sait lire : avant la couche de sortie en 8 bits, il ne le notait pas.
export const installedSidecar = (runtime, rad) => runtime.sidecar ?? path.join(path.dirname(rad), 'sidecar', 'iq8r.rad');
export async function installRadianceNemochonk(hardware, rad, onLog = () => {}) {
  if (!LINUX) throw new Error('Radiance n’est installé par Harn que sous Linux');
  if (!(await sandboxAvailable())) throw new Error(`Cette version de Radiance n’est pas fusionnée : elle se compile et tourne isolée. ${SANDBOX_INSTALL}`);
  const { commit, tree, pr, repo, targets } = RADIANCE_NEMOCHONK;
  const dir = path.join(DIRS.runtime, 'radiance-nemochonk');
  const src = path.join(dir, `radiance-${commit.slice(0, 12)}`);
  const target = rdna4Target(hardware);
  const buildDir = path.join(src, `build-${target}`);
  const exe = path.join(buildDir, 'bin', 'radiance');
  const home = path.join(buildDir, 'radiance_home');
  const build = `${commit}@${target}`;
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  let rocm = await ensureRocm(onLog);
  if (!((await builtCommit(src)) === build && (await built(exe)))) {
    const media = await run('pkg-config', ['--exists', 'libavformat', 'libavcodec', 'libavutil', 'libswscale', 'libswresample']).then(() => true, () => false);
    if (!media) throw new Error(`Radiance décode les images avec FFmpeg : sudo apt install ${FFMPEG_DEV.join(' ')}`);
    if (hardware.buildTools && !hardware.buildTools.cmake) throw new Error('Radiance se compile avec cmake : sudo apt install cmake');
    const archive = await download({
      id: 'runtime:radiance-nemochonk', label: `Radiance (PR #${pr}, ${commit.slice(0, 7)})`,
      url: `https://codeberg.org/${repo}/archive/${commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `radiance-${commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, 'radiance');
    for (const folder of [src, unpacked]) await rm(folder, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    // Les sources reçues sont bien celles essayées : leur arbre git, recalculé.
    await run('git', ['init', '-q'], { cwd: src });
    await run('git', ['-c', 'core.autocrlf=false', 'add', '-A', '-f'], { cwd: src, maxBuffer: 64 * 2 ** 20 });
    const got = (await run('git', ['write-tree'], { cwd: src })).stdout.trim();
    if (got !== tree) throw new Error(`Radiance : les sources reçues ne sont pas celles essayées (arbre ${got.slice(0, 12)}, attendu ${tree.slice(0, 12)})`);
    // 5 à la fois : à 12, la compilation a été tuée sur la machine d'essai (2026-12-18).
    rocm = await compileRadiance({ src, buildDir, target, jobs: 5, targets }, onLog);
    if (!(await built(exe)) || !(await built(path.join(home, 'architectures', 'mistrallarge5.so')))) throw new Error('Radiance : la compilation n’a pas produit le serveur et son greffon');
    await writeFile(path.join(src, '.harn-commit'), build);
  }
  // Le tronc en 8 bits et la couche de sortie (~3,7 Go) : écrit sous un autre nom puis renommé, une coupure ne laisse rien de faux.
  const sidecar = nemochonkSidecar(rad);
  if (!(await built(sidecar))) {
    onLog('Conversion des couches communes en 8 bits (~2 min)');
    await mkdir(path.dirname(sidecar), { recursive: true });
    const folder = await realpath(path.dirname(sidecar));
    const temp = path.join(folder, 'iq8r-tete.part.rad');
    await rm(temp, { force: true });
    const source = await realpath(rad);
    const boxed = sandboxed(path.join(buildDir, 'bin', 'rad-sidecar'), [source, '-o', temp, '--recipe', path.join(RADIANCE_NEMOCHONK_ASSETS, 'trunk-iq8r.recipe')],
      { readable: [src, rocm, source, RADIANCE_NEMOCHONK_ASSETS], writable: [folder], cwd: src });
    const { command, args } = niced(boxed.command, boxed.args);
    await runLogged(command, args, { cwd: src, env: { ...process.env, LD_LIBRARY_PATH: path.join(rocm, 'lib'), RADIANCE_HOME: home }, timeout: 60 * 60_000 }, onLog);
    await rename(temp, path.join(folder, path.basename(sidecar)));
  }
  const info = { kind: 'radiance-nemochonk', commit, pr, build, dir, src, exe, home, rocm, sidecar, isolated: true,
    builtWith: `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['radiance-nemochonk'] = info; });
  return info;
}

// ── Radiance pour Muse Glimmer 1.5 : la 2.11.0, deux PR de Radiance et deux correctifs de Spizzerp ──
// Une version à part, dans son propre dossier : la 2.5.0 corrigée d'Inkling et de Qwen4 ne lit pas la 1.5.
// Les PR #1433 (gabarit et canaux de la 1.5, attention derrière un long contexte) et #1500, puis la lecture
// des réponses (Spizzerp), dans l'ordre de son build.sh. Compilée ET lancée dans la bulle. À retirer quand une
// version publiée contiendra la #1433 (reprise à la main par l'auteur de Radiance le 2026-12-20).
export const RADIANCE_GLIMMER = {
  repo: 'StillDeadcode/radiance', tag: 'v2.11.0',
  commit: '127f164786e107d2c93c7021d9711db1c06a4a43',
  // L'arbre git après les correctifs : celui mesuré ici et par Spizzerp.
  tree: '2dd1c9d1db3ba60f80f5fc9bf28dd2044d04cf67',
  patches: [
    '0001-museglimmer-support-Muse-Glimmer-1.5-template-chat-c.patch',
    '0002-libr4d-enable-prefill-KV-split-O_PSPLIT-for-h128_gqa.patch',
    '0003-libr4d-extend-attn_decode_h128_gqa16-to-q_len-16-NW-.patch',
    '0004-museglimmer-set-chain_pays-RAD_CHAIN_ALWAYS-87-TP4-I.patch',
    '0005-museglimmer-read-a-channel-header-that-names-no-reci.patch',
    '0006-museglimmer-a-repeated-or-bare-message-after-a-heade.patch',
  ],
  // Les bibliothèques de noyaux des mesures ; spechub porte le tirage du brouillon (dflash_couple_propose),
  // sans lui le modèle ne se charge pas.
  targets: ['radiance', 'museglimmer', 'libr4d', 'spechub', 'glm', 'libref', 'libavx', 'libgeneric', 'libquant'],
  // Deux instructions par cycle (VOPD), que Radiance coupe hors de son image : R9700, 2026-12-22, +2 % en
  // lecture des prompts, rien en génération, mêmes réponses.
  options: ['-DRAD_HIP_VOPD_REPEATABLE=ON'],
};
export const RADIANCE_GLIMMER_ASSETS = fileURLToPath(new URL('./assets/radiance-glimmer/', import.meta.url));
export async function installRadianceGlimmer(hardware, onLog = () => {}) {
  if (!LINUX) throw new Error('Radiance n’est installé par Harn que sous Linux');
  if (!(await sandboxAvailable())) throw new Error(`Cette version de Radiance se compile et tourne isolée. ${SANDBOX_INSTALL}`);
  const { commit, tree, tag, repo, patches, targets, options } = RADIANCE_GLIMMER;
  const dir = path.join(DIRS.runtime, 'radiance-glimmer');
  const src = path.join(dir, `radiance-${commit.slice(0, 12)}-${tree.slice(0, 8)}`);
  const target = rdna4Target(hardware);
  const buildDir = path.join(src, `build-${target}`);
  const exe = path.join(buildDir, 'bin', 'radiance');
  const home = path.join(buildDir, 'radiance_home');
  const build = `${commit}+${tree.slice(0, 12)}@${target}`;
  const built = async (file) => Boolean(await stat(file).catch(() => null));
  const ready = async () => (await Promise.all([exe, ...['architectures/museglimmer.so', 'kernels/libr4d.so', 'kernels/spechub.so'].map((file) => path.join(home, file))].map(built))).every(Boolean);
  let rocm = await ensureRocm(onLog);
  if (!((await builtCommit(src)) === build && (await ready()))) {
    const media = await run('pkg-config', ['--exists', 'libavformat', 'libavcodec', 'libavutil', 'libswscale', 'libswresample']).then(() => true, () => false);
    if (!media) throw new Error(`Radiance décode les images avec FFmpeg : sudo apt install ${FFMPEG_DEV.join(' ')}`);
    if (hardware.buildTools && !hardware.buildTools.cmake) throw new Error('Radiance se compile avec cmake : sudo apt install cmake');
    await mkdir(dir, { recursive: true });
    const archive = await download({
      id: 'runtime:radiance-glimmer', label: `Radiance ${tag} (Muse Glimmer)`,
      url: `https://codeberg.org/${repo}/archive/${commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `radiance-${commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, 'radiance');
    for (const folder of [src, unpacked]) await rm(folder, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, src);
    // git am n'exécute rien : appliqué hors de la bulle, sur un dépôt créé pour l'occasion.
    const git = (args) => runLogged('git', ['-c', 'user.name=harn', '-c', 'user.email=harn@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: src }, onLog);
    await git(['init', '-q']);
    await git(['add', '-A', '-f']);
    await git(['commit', '-q', '-m', `radiance ${tag}`]);
    onLog(`Correctifs pour Muse Glimmer 1.5 (${patches.length})`);
    await git(['am', '-q', ...patches.map((name) => path.join(RADIANCE_GLIMMER_ASSETS, name))]);
    const got = (await run('git', ['rev-parse', 'HEAD^{tree}'], { cwd: src })).stdout.trim();
    if (got !== tree) throw new Error(`Radiance : les sources corrigées ne sont pas celles mesurées (arbre ${got.slice(0, 12)}, attendu ${tree.slice(0, 12)})`);
    rocm = await compileRadiance({ src, buildDir, target, jobs: 12, targets, options }, onLog);
    if (!(await ready())) throw new Error('Radiance : la compilation n’a pas produit le serveur et son greffon');
    await writeFile(path.join(src, '.harn-commit'), build);
  }
  const info = { kind: 'radiance-glimmer', commit, tag, build, dir, src, exe, home, rocm, isolated: true,
    builtWith: `ROCm ${ROCM.version}, ${target}`, installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['radiance-glimmer'] = info; });
  return info;
}

// ── Gemma Challenge : le moteur des soumissions du Fast Gemma Challenge (Hugging Face, 2026) ──
// La soumission gemma-slayer w188-ctk49-n64 (511 tok/s vérifiés sur A10G) : son serve.py, ses
// patchs, son vLLM nightly. Deux fiches s'en servent (model.challengeStack) :
// - 'submission' : la pile telle quelle, pour se comparer au challenge. Gemma 4 E4B int4 privé de
//   5 couches (bake osoi5), lm_head réduit à 12 288 tokens, fenêtre 188, brouillon ré-entraîné, 4k ;
// - 'qat' : ce qu'elle a de sans perte (boucle MTP K=7 en un seul graphe CUDA, split-KV en
//   vérification, échauffement) sur le checkpoint QAT W4A16 officiel complet et le brouillon de
//   Google, à 131k. Le brouillon ré-entraîné y perd 30 % en français, le budget de centroïdes
//   (32/49/64) ne change rien : on garde ceux de la soumission.
// Les fichiers des buckets du challenge ne sont pas versionnés : vérifiés par leur empreinte,
// relevée le 28/10/2026 ; les dépôts Google sont figés à un commit.
const CHALLENGE_BUCKET = 'hf://buckets/gemma-challenge';
const CHALLENGE_SUBMISSION = {
  path: 'gemma-gemma-slayer/submissions/gemma-slayer/w188-ctk49-n64-fork',
  files: {
    'detok_endonly.py': 'e24accb1b4a10b80a2409edfdce1b010268e82327c4abffe6274a668be20fcd1',
    'fa_sliding_patch.py': '3effdca8c2da666ffcab8caaf7f9755a0a8d1f2352a9be2a49134989b378f84d',
    'lsk_patch.py': 'a702b617bd9fab833ab407e2c7f5dd7a72ad16cb6a44dde1edba7c65c15f0f24',
    'manifest.json': '050fdb6d27a7fc4c5b420624308303e6ec993c540b4e80e60d3d1a4d17efda24',
    'serve_patch_pck04.py': '5491e358743a936f408d9c7d39732d106bb8d63813be59a2f6f9627dd474dc0b',
    'serve_patch_precache.py': 'c0ff6dcf344196b32c907221dfd17eac342eb49dfee831fc93026662d101857a',
    'serve_patch_warmup_bridge.py': '001009a88e524eb33bf803cd61dfad6dedb89420032244056ab2d2376c03600b',
    'serve.py': '33e3618bc61c17ca112b3361da68b0dcd1ea9a36f1ffa94aa9b84c36a2bfe37f',
    'sitecustomize.py': 'b8c48143449264cba97a7b865159dd956692c19ae07381c7f5b0a02118d85aec',
    'splitkv_verify_patch.py': 'fa321f4761b746e2e6a56c87539b7268f5445fc41a0d91f57e2d4c43cc227e33',
    'steptime_patch.py': '0558345ba60a533d8022e4d2b1e899e1246621bc2c6272e64851fc8c72bdf9aa',
  },
};
const CHALLENGE_WEIGHTS = { path: 'gemma-chiku-inu/weights/osoi5-v0-baked', sha256: '96ddb126a1e7b90d700b01dab98c491ee50784bb55847eb39f8b67f91ea91d30' };
const CHALLENGE_KEEPSET = { path: 'gemma-dixie-flatline/weights/int4-pck04c-12k/pck04_keepset.json', sha256: 'c0853633c1ad5a6b741a43524ee505f7d5994767d49d495d061a726822f3dc1d' };
const CHALLENGE_DRAFTER = { path: 'gemma-kenyan-duma/weights/drafter-ft/ft-v1-epoch_001', sha256: 'ed159e334999fd6b5f2d0dbad026346d4efac89eb7c6f55c5cdb042eca5dd18e' };
const QAT_TARGET = { repo: 'google/gemma-4-E4B-it-qat-w4a16-ct', revision: '6cd26aaa2357fb2bad8c51699a7558a4d1a965bb', sha256: '19d89d2a4b3e401a3eae75ec08ab112810421a036c91d8c8226b686be7fe0c5d', dir: 'qat-w4a16' };
const QAT_DRAFTER = { repo: 'google/gemma-4-E4B-it-qat-q4_0-unquantized-assistant', revision: '27f8d204f09f2be353d6ff0bf0d012792b13c79f', sha256: '9d0e2053067590cae9a8f4fcc57eefbe20dff90599360458ebd451e5cb5c947d', dir: 'qat-assistant' };
// Les dépendances du manifeste, plus le client hf (buckets) que serve.py appelle.
const CHALLENGE_PIP = ['https://wheels.vllm.ai/3e8afdf78598afc8be999a6a049be3a5fe182e48/vllm-0.22.1rc1.dev307%2Bg3e8afdf78.cu129-cp38-abi3-manylinux_2_28_x86_64.whl',
  'transformers==5.9.0', 'jinja2==3.1.6', 'MarkupSafe==3.0.3', 'orjson==3.10.18', 'safetensors', 'torch', 'huggingface_hub', 'hf_transfer'];
// L'échauffement (64 prompts synthétiques) interroge le serveur sans clé : avec VLLM_API_KEY, il
// reçoit des 401 et le serveur finit par s'ouvrir à froid. Seul écart au code de la soumission.
const WARMUP_AUTH = {
  old: '        headers={"Content-Type": "application/json"},\n',
  new: '        headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {os.environ[\'VLLM_API_KEY\']}"} if os.environ.get("VLLM_API_KEY") else {})},\n',
};
// Les dossiers de poids de chaque fiche, sous runtime/gemma-challenge/models.
export const CHALLENGE_STACK_DIRS = { submission: ['osoi5-12k', 'drafter-ft-v1-epoch_001'], qat: [QAT_TARGET.dir, QAT_DRAFTER.dir] };

async function checkSha(file, expected) {
  const actual = (await hashFile(file)).digest('hex');
  if (actual !== expected) throw new Error(`Empreinte différente pour ${path.basename(file)} : attendu ${expected.slice(0, 16)}…, reçu ${actual.slice(0, 16)}…`);
}

export async function installGemmaChallenge(model, onLog = () => {}) {
  if (!LINUX) throw new Error('Le moteur du Gemma Challenge n’est installé par Harn que sous Linux');
  const dir = path.join(DIRS.runtime, 'gemma-challenge');
  const venv = path.join(dir, 'venv');
  const python = path.join(venv, 'bin', 'python');
  const hf = path.join(venv, 'bin', 'hf');
  const submission = path.join(dir, 'submission');
  const models = path.join(dir, 'models');
  const step = (command, args, options = {}) => {
    onLog(`${path.basename(command)} ${args.join(' ')}`);
    return runLogged(command, args, { cwd: dir, timeout: 3 * 3600_000, ...options, env: { ...process.env, HF_XET_HIGH_PERFORMANCE: '1', ...options.env } }, onLog);
  };
  await mkdir(models, { recursive: true });

  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    await step(uv, ['venv', '--python', '3.12', '--seed', 'venv']);
    // En copie : serve.py réécrit des sources de vLLM sur place. En liens physiques (le défaut de
    // uv), il réécrirait aussi le cache de uv, et tout venv suivant hériterait d'un vLLM patché.
    await step(uv, ['pip', 'install', '--python', python, '--link-mode', 'copy', ...CHALLENGE_PIP]);
    await markReady(venv);
  }

  if (!(await ready(submission))) {
    await rm(submission, { recursive: true, force: true });
    await step(hf, ['buckets', 'sync', `${CHALLENGE_BUCKET}/${CHALLENGE_SUBMISSION.path}`, submission]);
    for (const [name, sha256] of Object.entries(CHALLENGE_SUBMISSION.files)) await checkSha(path.join(submission, name), sha256);
    const warmup = path.join(submission, 'serve_patch_warmup_bridge.py');
    await writeFile(warmup, (await readFile(warmup, 'utf8')).replace(WARMUP_AUTH.old, WARMUP_AUTH.new));
    await markReady(submission);
  }

  const previous = getState().runtimes['gemma-challenge'] ?? {};
  const info = { ...previous, kind: 'gemma-challenge', dir, submission, installedAt: new Date().toISOString() };
  // Première version de l'état : les chemins de la pile du challenge à plat.
  if (previous.model && !previous.submissionStack) info.submissionStack = { model: previous.model, drafter: previous.drafter };
  if (model.challengeStack === 'qat') {
    for (const source of [QAT_TARGET, QAT_DRAFTER]) {
      const target = path.join(models, source.dir);
      if (await ready(target)) continue;
      await rm(target, { recursive: true, force: true });
      await step(hf, ['download', source.repo, '--revision', source.revision, '--local-dir', target]);
      await checkSha(path.join(target, 'model.safetensors'), source.sha256);
      await markReady(target);
    }
    info.qat = { model: path.join(models, QAT_TARGET.dir), drafter: path.join(models, QAT_DRAFTER.dir) };
  } else {
    // Le bake osoi5 (8,5 Go), réduit sur place à 12k lignes de lm_head par le code de la
    // soumission, comme son serve.py le fait au premier démarrage du job ; l'original est effacé.
    const target = path.join(models, 'osoi5-12k');
    if (!(await ready(target))) {
      const source = path.join(models, 'osoi5-v0-baked');
      const keepset = path.join(models, 'keepset-12k.json');
      await rm(target, { recursive: true, force: true });
      if (!(await stat(path.join(source, 'model.safetensors')).catch(() => null))) await step(hf, ['buckets', 'sync', `${CHALLENGE_BUCKET}/${CHALLENGE_WEIGHTS.path}`, source]);
      await checkSha(path.join(source, 'model.safetensors'), CHALLENGE_WEIGHTS.sha256);
      await step(hf, ['buckets', 'cp', `${CHALLENGE_BUCKET}/${CHALLENGE_KEEPSET.path}`, keepset]);
      await checkSha(keepset, CHALLENGE_KEEPSET.sha256);
      await step(python, ['-c', `import serve; serve._prune_lm_head_rows(${JSON.stringify(source)}, ${JSON.stringify(keepset)}, ${JSON.stringify(target)})`], { cwd: submission });
      await markReady(target);
      await rm(source, { recursive: true, force: true });
      await rm(keepset, { force: true });
    }
    const drafter = path.join(models, 'drafter-ft-v1-epoch_001');
    if (!(await ready(drafter))) {
      await rm(drafter, { recursive: true, force: true });
      await step(hf, ['buckets', 'sync', `${CHALLENGE_BUCKET}/${CHALLENGE_DRAFTER.path}`, drafter]);
      await checkSha(path.join(drafter, 'model.safetensors'), CHALLENGE_DRAFTER.sha256);
      await markReady(drafter);
    }
    info.submissionStack = { model: target, drafter };
  }
  delete info.model;
  delete info.drafter;
  update((s) => { s.runtimes['gemma-challenge'] = info; });
  return info;
}

// ── La voix : vLLM-Omni, un moteur pour tous les modèles de voix (src/voice.mjs) ──
// Un venv à part. ninja : vLLM compile ses noyaux au premier démarrage. Celui d'avant (installé
// pour Voxtral seul, dans runtime/voxtral) est repris tel quel par la migration 7 : un venv ne se
// déplace pas (ses scripts ont son chemin en dur).
const VOICE_PIP = ['vllm==0.32.0', 'vllm-omni==0.32.0', 'huggingface_hub', 'ninja'];

const voiceStep = (dir, onLog) => (command, args) => {
  onLog(`${path.basename(command)} ${args.join(' ')}`);
  return runLogged(command, args, { cwd: dir, timeout: 3 * 3600_000, env: { ...process.env, HF_XET_HIGH_PERFORMANCE: '1' } }, onLog);
};

export async function installVoiceEngine(onLog = () => {}) {
  if (!LINUX) throw new Error('La voix n’est installée par Harn que sous Linux');
  const known = getState().runtimes?.['vllm-omni'];
  if (known?.installedAt && await ready(known.venv)) return known;
  const dir = path.join(DIRS.runtime, 'vllm-omni');
  const venv = path.join(dir, 'venv');
  await mkdir(dir, { recursive: true });
  const step = voiceStep(dir, onLog);
  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    await step(uv, ['venv', '--python', '3.12', '--seed', 'venv']);
    await step(uv, ['pip', 'install', '--python', path.join(venv, 'bin', 'python'), '--link-mode', 'copy', ...VOICE_PIP]);
    await markReady(venv);
  }
  const info = { kind: 'vllm-omni', dir, venv, version: '0.32.0', installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['vllm-omni'] = info; });
  return info;
}

// La voix sur une Radeon RDNA4 : le vLLM-Omni de pip vise Cuda. Harn construit l'image radiance-omni
// (src/assets/radiance-omni/Containerfile : l'image de Radiance, vLLM 0.30 sur ROCm 7.14, plus
// vLLM-Omni 0.30), dont le nom porte l'empreinte du Containerfile : modifié, il est reconstruit.
// Validée sur une R9700 par Sophia (2026-12-08) : Qwen3-TTS 1.7B Base en flux, ~2 fois le temps réel.
export const VOICE_CONTAINER_ASSETS = fileURLToPath(new URL('./assets/radiance-omni/', import.meta.url));
export async function installVoiceContainer(onLog = () => {}) {
  if (!LINUX) throw new Error('La voix n’est installée par Harn que sous Linux');
  if (!(await run('podman', ['--version']).then(() => true, () => false))) throw new Error('La voix sur une Radeon passe par Podman : sudo apt install podman');
  const recipe = await readFile(path.join(VOICE_CONTAINER_ASSETS, 'Containerfile'));
  const image = `localhost/harn-radiance-omni:0.30-${createHash('sha256').update(recipe).digest('hex').slice(0, 12)}`;
  const known = getState().runtimes?.['vllm-omni-rocm'];
  const exists = (ref) => run('podman', ['image', 'exists', ref]).then(() => true, () => false);
  if (known?.installedAt && known.image === image && await exists(image)) return known;
  const dir = path.join(DIRS.runtime, 'vllm-omni-rocm');
  await mkdir(path.join(dir, 'cache'), { recursive: true });
  const step = voiceStep(dir, onLog);
  if (!(await exists(image))) {
    // L'image de Radiance, figée comme pour le moteur radiance (installRadiance).
    let base = RADIANCE_IMAGE;
    if (!(await exists(RADIANCE_IMAGE))) {
      if (await exists(RADIANCE_IMAGE_ID)) base = RADIANCE_IMAGE_ID;
      else await step('podman', ['pull', RADIANCE_IMAGE]);
    }
    await step('podman', ['build', '-t', image, '--build-arg', `BASE=${base}`, '-f', path.join(VOICE_CONTAINER_ASSETS, 'Containerfile'), VOICE_CONTAINER_ASSETS]);
  }
  const info = { kind: 'vllm-omni-rocm', image, dir, version: '0.30.0', installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['vllm-omni-rocm'] = info; });
  return info;
}

// Les poids d'un modèle de voix, à la révision donnée, par le hf du venv (ou de l'image, image).
// dest peut être un lien vers un autre disque (storage.mjs) : on vide son contenu sans toucher au
// lien, et le conteneur reçoit le vrai dossier (un lien n'y mènerait nulle part).
export async function downloadVoiceWeights({ repo, revision, dest, venv, image = null }, onLog = () => {}) {
  if (await ready(dest)) return dest;
  await mkdir(dest, { recursive: true });
  for (const name of await readdir(dest)) await rm(path.join(dest, name), { recursive: true, force: true });
  const rev = revision ? ['--revision', revision] : [];
  if (image) {
    await voiceStep(path.dirname(dest), onLog)('podman', ['run', '--rm', '-e', 'HF_XET_HIGH_PERFORMANCE=1', '-v', `${await realpath(dest)}:/models/out`,
      '--entrypoint', '/opt/vllm/bin/hf', image, 'download', repo, ...rev, '--local-dir', '/models/out']);
  } else {
    await voiceStep(path.dirname(dest), onLog)(path.join(venv, 'bin', 'hf'), ['download', repo, ...rev, '--local-dir', dest]);
  }
  await markReady(dest);
  return dest;
}

// ── La musique : ACE-Step 1.5, un moteur pour tous les modèles de musique (src/music.mjs) ──
// Le dépôt à un commit figé, un venv Python 3.12 et le serveur de Harn (src/assets/ace-step/serve.py),
// qui pilote ACE-Step par son API Python. PyTorch selon la carte, en un seul jeu cohérent : les
// dépendances d'ACE-Step, prises seules, tirent le torch Cuda de PyPI par-dessus celui de ROCm.
// Radeon : le seul trio publié pour ROCm 7.1 (torch 2.11, vision 0.26, audio 2.11), validé sur une
// R9700 le 2026-12-13. Nvidia : celui que fixe le pyproject d'ACE-Step (Cuda 12.8).
export const ACE_STEP = { repo: 'ace-step/ACE-Step-1.5', commit: 'ca1e85fe9430179831e6bc6be790c332190a3866' };
export const MUSIC_ASSETS = fileURLToPath(new URL('./assets/ace-step/', import.meta.url));
const ACE_STEP_TORCH = {
  rocm: { index: 'https://download.pytorch.org/whl/rocm7.1', pins: ['torch==2.11.0+rocm7.1', 'torchvision==0.26.0+rocm7.1', 'torchaudio==2.11.0+rocm7.1'] },
  cuda: { index: 'https://download.pytorch.org/whl/cu128', pins: ['torch==2.10.0+cu128', 'torchvision==0.25.0+cu128', 'torchaudio==2.10.0+cu128'] },
};
// Les dépendances d'ACE-Step (pyproject.toml), sans l'interface Gradio ni nano-vllm (Harn passe
// par le LM PyTorch, le seul qui tourne aussi sous ROCm). torchcodec manque sous ROCm : ACE-Step
// lit et écrit alors le son par soundfile.
const ACE_STEP_PIP = ['transformers>=4.51.0,<4.58.0', 'diffusers>=0.37.0', 'matplotlib>=3.7.5', 'scipy>=1.10.1', 'soundfile>=0.13.1',
  'loguru>=0.7.3', 'einops>=0.8.1', 'accelerate>=1.12.0', 'fastapi>=0.110.0', 'diskcache', 'numba>=0.63.1', 'vector-quantize-pytorch>=1.27.15',
  'torchao>=0.16.0,<0.17.0', 'toml', 'peft>=0.18.0', 'lycoris-lora', 'lightning>=2.0.0', 'tensorboard>=2.20.0', 'xxhash', 'modelscope',
  'typer-slim>=0.21.1', 'pytorch-wavelets>=1.3.0', 'pywavelets>=1.9.0', 'setuptools<72', 'huggingface_hub'];

export async function installMusicEngine(vendor, onLog = () => {}) {
  if (!LINUX) throw new Error('La musique n’est installée par Harn que sous Linux');
  const torch = ACE_STEP_TORCH[vendor === 'amd' ? 'rocm' : 'cuda'];
  const build = `${ACE_STEP.commit}@${vendor}`;
  const known = getState().runtimes?.['ace-step'];
  if (known?.build === build && await ready(known.venv) && await ready(known.repo)) return known;
  const dir = path.join(DIRS.runtime, 'ace-step');
  const repo = path.join(dir, `ACE-Step-1.5-${ACE_STEP.commit.slice(0, 12)}`);
  const venv = path.join(dir, `venv-${vendor}`);
  await mkdir(dir, { recursive: true });
  const step = voiceStep(dir, onLog);
  if (!(await ready(repo))) {
    const archive = await download({
      id: 'runtime:ace-step',
      label: `ACE-Step 1.5 (${ACE_STEP.commit.slice(0, 7)})`,
      url: `https://github.com/${ACE_STEP.repo}/archive/${ACE_STEP.commit}.tar.gz`,
      dest: path.join(DIRS.downloads, `ace-step-${ACE_STEP.commit.slice(0, 7)}.tar.gz`),
    });
    const unpacked = path.join(dir, `ACE-Step-1.5-${ACE_STEP.commit}`);
    for (const folder of [repo, unpacked]) await rm(folder, { recursive: true, force: true });
    await extract(archive, dir);
    await rename(unpacked, repo);
    await markReady(repo);
  }
  if (!(await ready(venv))) {
    await rm(venv, { recursive: true, force: true });
    const uv = await uvCommand();
    await step(uv, ['venv', '--python', '3.12', '--seed', venv]);
    // Une seule résolution, torch épinglé à l'index de PyTorch : rien ne le remplace ensuite.
    await step(uv, ['pip', 'install', '--python', path.join(venv, 'bin', 'python'), '--link-mode', 'copy',
      '--index-url', torch.index, '--extra-index-url', 'https://pypi.org/simple', '--index-strategy', 'unsafe-best-match',
      ...torch.pins, ...ACE_STEP_PIP]);
    await markReady(venv);
  }
  const info = { kind: 'ace-step', dir, repo, venv, vendor, build, version: ACE_STEP.commit.slice(0, 7), installedAt: new Date().toISOString() };
  update((s) => { s.runtimes['ace-step'] = info; });
  return info;
}
