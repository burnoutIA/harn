// Veille des moteurs : Harn fige chaque moteur sur une version précise (un commit relu et essayé,
// ou une version publiée de llama.cpp). Une fois par jour, on regarde si ses auteurs ont publié
// plus récent, et ce que cette version apporterait aux modèles installés ici (une architecture,
// un tokeniseur que la version figée ne lit pas).
//
// Mettre à jour reste un choix de l'utilisateur, moteur par moteur (c'est du code tiers que Harn
// exécutera) : la nouvelle version est compilée ou installée à côté de l'ancienne, les modèles qui
// s'en servent repassent au banc, et si l'un d'eux échoue ou ralentit, on revient à l'ancienne
// version avec ses réglages. L'accord est noté dans state.enginePins (runtimes.mjs, pinnedRef).
import { modelById } from './catalog.mjs';
import { codeRef, engineSheet, ensureEngine } from './engines.mjs';
import { github } from './github.mjs';
import { installLlama, latestRelease, INK2, LFM3, RADIANCE_GLIMMER, RADIANCE_NATIVE, STRATA, STRATA_INKLING } from './runtimes.mjs';
import { getState, update } from './state.mjs';

const EVERY_MS = 24 * 60 * 60 * 1000;
// Un banc plus lent que l'ancien au-delà du bruit de mesure : la mise à jour est défaite.
const SLOWER = 0.03;
const gh = (route) => github(route, { ttl: 60 * 60 * 1000, timeout: 20_000 });
const raw = (repo, ref, file) => fetch(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`, { signal: AbortSignal.timeout(20_000) })
  .then((r) => (r.ok ? r.text() : null)).catch(() => null);

const installedModels = () => Object.entries(getState().models ?? {})
  .filter(([, entry]) => entry?.installedAt && !entry.installing)
  .map(([id]) => modelById(id)).filter(Boolean);
const forkOf = (model) => getState().profiles?.[model.id]?.tuning?.fork ?? null;
const OWN_ENGINES = new Set(['strata', 'strata-inkling', 'radiance-native', 'ink2', 'lfm3', 'hyperqwen', 'radiance', 'gemma-challenge', 'prism', 'paiton']);

// Un moteur llama.cpp lit-il ce modèle : son architecture et le découpage de son tokeniseur.
async function llamaKnows(repo, ref, model) {
  const { arch, tokenizerPre: pre } = model.profile ?? {};
  if (!arch) return false;
  const archs = await raw(repo, ref, 'src/llama-arch.cpp');
  if (!archs?.includes(`"${arch}"`)) return false;
  if (!pre) return true;
  return Boolean((await raw(repo, ref, 'src/llama-vocab.cpp'))?.includes(`"${pre}"`));
}

// Les moteurs suivis. track : 'release' (dernière version publiée) ou 'branch' (tête de la branche
// par défaut, filtrée sur un dossier quand le dépôt en porte plusieurs). manual : la montée de
// version demande un travail sur le code de Harn, la veille la signale seulement.
const WATCHED = [
  {
    // Ses versions bNNNNN sont publiées en « prerelease » depuis fin 2026 : acceptées quand même.
    id: 'llama', label: 'llama.cpp', repo: 'ggml-org/llama.cpp', track: 'release', tag: /^b\d+$/, prerelease: true,
    current: () => Object.values(getState().runtimes ?? {}).find((r) => r.kind === 'llama' && r.tag)?.tag ?? null,
    uses: (model) => (!model.engine || model.engine === 'llama') && !forkOf(model) && !model.engineOnly,
    // Un modèle épinglé à un fork faute de support officiel : la nouvelle version le lit-elle ?
    unlocks: async (ref) => {
      const found = [];
      for (const model of installedModels().filter((m) => m.engineOnly && !OWN_ENGINES.has(m.engine))) {
        if (await llamaKnows('ggml-org/llama.cpp', ref, model)) found.push({ id: model.id, what: `lit ${model.profile.tokenizerPre ? `le tokeniseur « ${model.profile.tokenizerPre} »` : `l’architecture « ${model.profile.arch} »`} (aujourd’hui servi par ${engineSheet(model.engineOnly).label})` });
      }
      return found;
    },
  },
  {
    id: 'llamampere', label: 'llamAmpere', repo: 'JakeATX/llamAmpere', track: 'release', tag: /^v\d/,
    code: () => codeRef('llamampere'), uses: (model) => forkOf(model) === 'llamampere',
  },
  {
    // Le fork de Harn (burnoutIA/llama-cpp-rdna-boosts) suit les publications de stew675 : monter de
    // version, c'est reposer les blocs de Harn sur la nouvelle série (HARN.md du fork), puis changer
    // ref, base et tree dans engines.mjs.
    id: 'rdnaboosts', label: 'llama.cpp RDNA Boosts', repo: 'stew675/llama-cpp-rdna-boosts', track: 'release', tag: /-r\d+$/,
    current: () => engineSheet('rdnaboosts').upstreamTag, manual: 'reposer les blocs de Harn sur la nouvelle série (fork burnoutIA), puis changer ref, base et tree dans engines.mjs',
    uses: (model) => forkOf(model) === 'rdnaboosts' || model.engineOnly === 'rdnaboosts',
  },
  {
    id: 'strata', label: 'Strata', repo: STRATA.repo, track: 'release', tag: /^v\d/, code: () => STRATA.code,
    uses: (model) => model.engine === 'strata',
    // Strata ne prend un Flash-Next que s'il lit le découpage de son tokeniseur (Qwen4 : « qwen4 »).
    // Les découpages des Flash-Next installés que cette version nomme (« "qwen4" » dans son code).
    reads: async (ref) => {
      const text = await raw(STRATA.repo, ref, 'terminal/tools/strata_tokenizer.py');
      const wanted = [...new Set(installedModels().map((m) => m.profile?.arch === 'qwen4exp' && m.profile.tokenizerPre).filter(Boolean))];
      return text ? wanted.filter((pre) => text.includes(`"${pre}"`)) : [];
    },
    unlocks: async (ref, reads) => installedModels()
      .filter((m) => m.profile?.arch === 'qwen4exp' && m.engine !== 'strata' && m.profile.tokenizerPre && reads.includes(m.profile.tokenizerPre))
      .map((m) => ({ id: m.id, what: `lit son tokeniseur « ${m.profile.tokenizerPre} » : à réinstaller pour le comparer sous Strata` })),
  },
  {
    id: 'strata-inkling', label: 'Strata (Inkling)', repo: STRATA_INKLING.repo, track: 'release', tag: /^v\d/, code: () => STRATA_INKLING.code,
    uses: (model) => model.engine === 'strata-inkling',
  },
  {
    // Sur Codeberg : ses versions publiées. Harn y pose les correctifs de Spizzerp, écrits pour la 2.5.0 :
    // monter de version, c'est vérifier qu'ils s'appliquent (ou que la version les contient déjà).
    id: 'radiance-native', label: 'Radiance natif', repo: RADIANCE_NATIVE.repo, track: 'codeberg', tag: /^v\d/,
    current: () => RADIANCE_NATIVE.tag, manual: 'reposer les correctifs de src/assets/radiance-native sur la nouvelle version (ou les retirer s’ils y sont), puis changer code, tag et tree dans runtimes.mjs',
    uses: (model) => model.engine === 'radiance-native' && !model.radianceBuild,
  },
  {
    // La version suivante devrait contenir la PR #1433 : les correctifs correspondants seront à retirer.
    id: 'radiance-glimmer', label: 'Radiance (Muse Glimmer)', repo: RADIANCE_GLIMMER.repo, track: 'codeberg', tag: /^v\d/,
    current: () => RADIANCE_GLIMMER.tag, manual: 'reposer les correctifs de src/assets/radiance-glimmer sur la nouvelle version (retirer ceux qui y sont), puis changer commit, tag et tree dans runtimes.mjs',
    uses: (model) => model.radianceBuild === 'glimmer',
  },
  { id: 'ink2', label: 'Moteur sur mesure Inkling', repo: INK2.repo, track: 'branch', dir: 'inkling2/', code: () => INK2.code, uses: (model) => model.engine === 'ink2' },
  { id: 'lfm3', label: 'Moteur sur mesure LFM3', repo: LFM3.repo, track: 'branch', dir: 'lfm3/', code: () => LFM3.code, uses: (model) => model.engine === 'lfm3' },
];

// Un moteur est suivi s'il sert un modèle installé ou s'il est installé ici.
const relevant = (engine) => installedModels().some(engine.uses)
  || Object.values(getState().runtimes ?? {}).some((r) => r.kind === engine.id)
  || (engine.id === 'strata' && installedModels().some((m) => m.profile?.arch === 'qwen4exp'));

// La version en service : celle acceptée, sinon celle du code.
function inService(engine) {
  if (engine.current) return engine.current();
  const pin = getState().enginePins?.[engine.id];
  const code = engine.code();
  return pin?.code === code ? pin.ref : code;
}

async function latest(engine) {
  if (engine.track === 'release') {
    // llama.cpp : la dernière qui publie des binaires pour ce système, celle qu'installLlama prendrait.
    const release = engine.id === 'llama' ? await latestRelease({ repo: engine.repo, tag: engine.tag })
      : (await gh(`/repos/${engine.repo}/releases?per_page=15`)).find((r) => !r.draft && (engine.prerelease || !r.prerelease) && engine.tag.test(r.tag_name));
    if (!release) return null;
    const commit = await gh(`/repos/${engine.repo}/commits/${encodeURIComponent(release.tag_name)}`);
    return { tag: release.tag_name, sha: commit.sha, date: release.published_at, url: release.html_url };
  }
  const info = await gh(`/repos/${engine.repo}`);
  const head = await gh(`/repos/${engine.repo}/commits/${info.default_branch}`);
  return { tag: null, sha: head.sha, date: head.commit.committer.date, url: `${info.html_url}/commits/${info.default_branch}` };
}

// Codeberg (API Gitea) : la dernière étiquette de version (Radiance n'y publie pas de « releases »),
// comparée par son nom à celle en service.
const semver = (tag) => tag.replace(/^v/, '').split('.').map(Number);
const newer = (a, b) => { const [x, y] = [semver(a), semver(b)]; for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
async function checkCodeberg(engine, base, current, models) {
  const api = (route) => fetch(`https://codeberg.org/api/v1/repos/${engine.repo}${route}`, { headers: { 'User-Agent': 'harn' }, signal: AbortSignal.timeout(20_000) })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Codeberg a répondu ${r.status}`))));
  const tags = (await api('/tags?limit=50')).filter((t) => /^v\d+\.\d+\.\d+$/.test(t.name));
  const last = tags.reduce((best, t) => (!best || newer(t.name, best.name) ? t : best), null);
  if (!last) return { ...base, current, models, status: 'current' };
  const target = { tag: last.name, sha: last.commit?.sha ?? null, date: last.commit?.created ?? null, url: `https://codeberg.org/${engine.repo}/src/tag/${last.name}` };
  if (!newer(last.name, current)) return { ...base, current, models, status: 'current', target };
  const changes = String(last.message ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 6);
  return { ...base, current, models, status: 'available', target, ahead: null, changes, unlocks: [] };
}

async function checkOne(engine) {
  const base = { id: engine.id, label: engine.label, repo: engine.repo, manual: engine.manual ?? null, checkedAt: new Date().toISOString() };
  const current = inService(engine);
  const models = installedModels().filter(engine.uses).map((m) => m.id);
  if (engine.track === 'codeberg') return checkCodeberg(engine, base, current, models).catch((error) => ({ ...base, current, models, status: 'unknown', error: error.message.slice(0, 200) }));
  try {
    const target = await latest(engine);
    if (!target) return { ...base, current, models, status: 'current' };
    const diff = await gh(`/repos/${engine.repo}/compare/${encodeURIComponent(current)}...${target.sha}`).catch(() => null);
    if (!diff) return { ...base, current, models, status: 'unknown', target, error: 'version en service inconnue du dépôt' };
    let ahead = diff.status === 'ahead' || diff.status === 'diverged' ? diff.ahead_by : 0;
    // Un dépôt qui porte plusieurs moteurs (burnoutIA/moteurs) : seuls les changements de son dossier comptent.
    if (ahead && engine.dir && !(diff.files ?? []).some((f) => f.filename.startsWith(engine.dir))) ahead = 0;
    if (!ahead) return { ...base, current, models, status: 'current', target };
    const changes = (diff.commits ?? []).map((c) => c.commit.message.split('\n')[0]).filter((m) => !/^Merge\b/.test(m)).slice(-6).reverse();
    const reads = engine.reads ? await engine.reads(target.sha) : null;
    const unlocks = engine.unlocks ? await engine.unlocks(target.sha, reads ?? []) : [];
    return { ...base, current, models, status: 'available', target, ahead, changes, reads, unlocks };
  } catch (error) {
    const gone = /\(404\)/.test(error.message) ? `dépôt ${engine.repo} introuvable sur GitHub (supprimé ou rendu privé) : la version en service reste la seule` : null;
    return { ...base, current, models, status: 'unknown', error: gone ?? error.message.slice(0, 200) };
  }
}

let checking = null;
export function checkEngines() {
  checking ??= (async () => {
    update((s) => { s.engineWatch = { ...s.engineWatch, checking: true }; });
    const items = [];
    for (const engine of WATCHED.filter(relevant)) items.push(await checkOne(engine));
    update((s) => { s.engineWatch = { ...s.engineWatch, checking: false, checkedAt: new Date().toISOString(), items }; });
    return items;
  })().finally(() => { checking = null; });
  return checking;
}

export function watchEngines() {
  // Un passage interrompu (Harn relancé en route) : les drapeaux ne survivent pas au redémarrage.
  update((s) => {
    const was = s.engineWatch?.applying;
    s.engineWatch = { ...s.engineWatch, checking: false, applying: null, ...(was && { last: { id: was.id, ok: false, error: 'interrompue par un redémarrage de Harn', at: new Date().toISOString() } }) };
  });
  const last = Date.parse(getState().engineWatch?.checkedAt ?? 0);
  const first = Math.max(60_000, EVERY_MS - (Date.now() - last));
  setTimeout(() => { checkEngines().catch(() => {}); setInterval(() => checkEngines().catch(() => {}), EVERY_MS).unref?.(); }, first).unref?.();
}

const winnerTps = (id) => getState().profiles?.[id]?.bench?.winner?.tps ?? null;
const say = (id, detail) => update((s) => { s.engineWatch = { ...s.engineWatch, applying: { id, detail } }; });

// Préparer le moteur à la version voulue pour les modèles qui s'en servent (compilation ou
// installation ; leurs fichiers sont repris tels quels).
async function prepare(engine, models, onLog) {
  if (engine.id === 'llama') return installLlama('llama', getState().plan?.backend?.id, { refresh: true });
  if (engine.id === 'llamampere') return ensureEngine({ id: 'llamampere' }, { onLog });
  const { installModelFiles } = await import('./model-files.mjs');
  for (const model of models) {
    try { await installModelFiles(model); } finally { update((s) => { if (s.models[model.id]) s.models[model.id].installing = false; }); }
  }
}

// Passer un moteur à la version relevée par la veille, puis repasser ses modèles au banc. Rend
// { ok, results } ; ok false : version précédente remise.
export async function applyEngineUpdate(id) {
  const engine = WATCHED.find((e) => e.id === id);
  const item = getState().engineWatch?.items?.find((i) => i.id === id);
  if (!engine || item?.status !== 'available') throw new Error('Pas de mise à jour relevée pour ce moteur');
  if (engine.manual) throw new Error(`${engine.label} : ${engine.manual}`);
  if (getState().engineWatch?.applying) throw new Error('Une mise à jour de moteur est déjà en cours');
  const { tuneModel } = await import('./bench.mjs');
  const models = installedModels().filter(engine.uses);
  const before = {
    pin: getState().enginePins?.[id] ?? null,
    profiles: Object.fromEntries(models.map((m) => [m.id, structuredClone(getState().profiles?.[m.id] ?? null)])),
    runtimes: Object.fromEntries(Object.entries(getState().runtimes ?? {}).filter(([, r]) => r.kind === id || (id === 'strata' && r.kind === 'strata')).map(([k, r]) => [k, structuredClone(r)])),
  };
  const label = item.target.tag ?? item.target.sha.slice(0, 7);
  const onLog = () => {};
  const results = [];
  say(id, `${engine.label} ${label} : préparation`);
  try {
    if (engine.code) {
      update((s) => { s.enginePins = { ...s.enginePins, [id]: { ref: item.target.sha, tag: item.target.tag, code: engine.code(), reads: item.reads ?? undefined, at: new Date().toISOString() } }; });
    }
    await prepare(engine, models, onLog);
    for (const model of models) {
      say(id, `${engine.label} ${label} : banc de ${model.name ?? model.id}`);
      const old = winnerTps(model.id);
      try {
        await tuneModel(model.id, { onProgress: (detail) => say(id, `${engine.label} ${label} · ${model.name ?? model.id} · ${detail}`) });
        const tps = winnerTps(model.id);
        results.push({ id: model.id, before: old, after: tps, ok: tps !== null && (old === null || tps >= old * (1 - SLOWER)) });
      } catch (error) {
        results.push({ id: model.id, before: old, after: null, ok: false, error: error.message.slice(0, 200) });
      }
    }
    const ok = results.every((r) => r.ok);
    if (!ok) await rollback(engine, models, before);
    update((s) => {
      s.engineWatch = { ...s.engineWatch, applying: null, last: { id, label, ok, results, at: new Date().toISOString() } };
      if (ok) s.engineWatch.items = (s.engineWatch.items ?? []).map((i) => (i.id === id ? { ...i, status: 'current', current: item.target.tag ?? item.target.sha, unlocks: [], changes: [] } : i));
    });
    return { ok, results };
  } catch (error) {
    await rollback(engine, models, before).catch(() => {});
    update((s) => { s.engineWatch = { ...s.engineWatch, applying: null, last: { id, label, ok: false, error: error.message.slice(0, 300), results, at: new Date().toISOString() } }; });
    throw error;
  }
}

// La version d'avant et ses réglages : l'accord retiré, les runtimes notés avant remis (leurs
// dossiers sont restés sur le disque), sauf Strata qui vit dans un seul dossier et se réinstalle.
async function rollback(engine, models, before) {
  say(engine.id, `${engine.label} : retour à la version précédente`);
  update((s) => {
    s.enginePins = { ...s.enginePins };
    if (before.pin) s.enginePins[engine.id] = before.pin; else delete s.enginePins[engine.id];
    for (const [key, runtime] of Object.entries(before.runtimes)) s.runtimes[key] = runtime;
    for (const [mid, profile] of Object.entries(before.profiles)) {
      if (profile) s.profiles[mid] = profile; else delete s.profiles[mid];
    }
  });
  if (engine.id === 'strata' && models.length) await prepare(engine, models, () => {});
}

export const engineWatchState = () => getState().engineWatch ?? {};
