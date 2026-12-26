// Veille d'un modèle attendu : où en est sa prise en charge dans les moteurs qui pourraient le servir
// ici, avant qu'ils aient publié une version. La veille des moteurs (engine-updates.mjs) ne voit que
// les versions publiées ; ici on suit les demandes de fusion et les fichiers déposés, une fois par
// jour. Lecture seule : rien n'est téléchargé, compilé ni installé.
import { github } from './github.mjs';
import { getState, update } from './state.mjs';

const EVERY_MS = 24 * 60 * 60 * 1000;
const NEWS_KEPT = 12;
const RANK = { none: 0, asked: 1, open: 2, merged: 3, files: 4 };

// term : le mot cherché dans les titres. engines : host « github » (par défaut), « codeberg », ou
// « hf » pour un moteur fermé, dont seuls les poids publiés par son auteur disent qu'il lit le modèle.
// files : les dépôts Hugging Face dont on attend de nouveaux fichiers.
export const AWAITED = [{
  id: 'nemochonk-nano', label: 'NemoChonk Nano 95B (Mistral)', term: 'NemoChonk',
  engines: [
    { id: 'strata', label: 'Strata', repo: 'Niko1221/Strata' },
    { id: 'polystrata', label: 'PolyStrata', repo: 'simplexai-labs/PolyStrata' },
    { id: 'radiance', label: 'Radiance', repo: 'StillDeadcode/radiance', host: 'codeberg' },
    { id: 'llama', label: 'llama.cpp', repo: 'ggml-org/llama.cpp' },
    { id: 'vllm', label: 'vLLM', repo: 'vllm-project/vllm' },
    { id: 'paiton', label: 'Paiton', author: 'EliovpAI', host: 'hf' },
    { id: 'bigmoeonedge', label: 'BigMoeOnEdge', repo: 'Helldez/BigMoeOnEdge' },
    { id: 'magnitude', label: 'Magnitude', author: 'magnitudedev', host: 'hf' },
  ],
  files: ['ggml-org/NemoChonk-Nano-95B-A7B-Preview-GGUF'],
}];

const getJson = (url) => fetch(url, { headers: { 'User-Agent': 'harn' }, signal: AbortSignal.timeout(20_000) })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${new URL(url).host} a répondu ${r.status}`))));

// Une PR ou une demande, GitHub et Codeberg (même forme) : seules celles dont le titre nomme le modèle.
function toEntry(item, term) {
  if (!String(item.title ?? '').toLowerCase().includes(term.toLowerCase())) return null;
  const pr = item.pull_request ?? null;
  const merged = Boolean(pr?.merged_at ?? pr?.merged);
  return { n: item.number, title: item.title.slice(0, 160), url: item.html_url, kind: pr ? 'pr' : 'issue', state: merged ? 'merged' : item.state === 'open' ? 'open' : 'closed' };
}

// Le plus avancé l'emporte : poids publiés, PR fusionnée, PR ouverte, simple demande. Une PR refermée
// sans fusion ne compte pas.
export function supportOf(entries) {
  if (entries.some((e) => e.kind === 'files')) return 'files';
  if (entries.some((e) => e.kind === 'pr' && e.state === 'merged')) return 'merged';
  if (entries.some((e) => e.kind === 'pr' && e.state === 'open')) return 'open';
  return entries.some((e) => e.kind === 'issue') ? 'asked' : 'none';
}

// Ce qui a changé depuis le dernier passage. Sans passage précédent (ou réussi), rien : c'est le point de départ.
export function newsBetween(before, after) {
  const news = [];
  for (const engine of after.engines) {
    const old = before?.engines?.find((e) => e.id === engine.id);
    if (!old?.entries || engine.error) continue;
    for (const entry of engine.entries) {
      const was = old.entries.find((e) => e.url === entry.url);
      if (entry.kind === 'files' && !was) news.push({ text: `${engine.label} : poids publiés, ${entry.title}`, url: entry.url });
      if (entry.kind !== 'pr') continue;
      if (entry.state === 'merged' && was?.state !== 'merged') news.push({ text: `${engine.label} : PR fusionnée, ${entry.title}`, url: entry.url });
      else if (entry.state === 'open' && !was) news.push({ text: `${engine.label} : nouvelle PR, ${entry.title}`, url: entry.url });
    }
  }
  for (const repo of after.files) {
    const old = before?.files?.find((f) => f.repo === repo.repo);
    if (!old?.names || repo.error) continue;
    for (const f of repo.names.filter((f) => !old.names.some((o) => o.name === f.name))) {
      news.push({ text: `Nouveau fichier : ${f.name}${f.bytes ? ` (${(f.bytes / 1e9).toFixed(1).replace('.', ',')} Go)` : ''}`, url: `https://huggingface.co/${repo.repo}` });
    }
  }
  return news;
}

async function look(model, before) {
  // GitHub : une recherche pour tous les dépôts à la fois (10 recherches par minute sans jeton).
  const onGithub = model.engines.filter((e) => (e.host ?? 'github') === 'github');
  const search = (kind) => github(`/search/issues?per_page=100&q=${encodeURIComponent(`${model.term} in:title is:${kind} ${onGithub.map((e) => `repo:${e.repo}`).join(' ')}`)}`, { ttl: 10 * 60_000 })
    .then((r) => r.items ?? []);
  const found = await Promise.all([search('pr'), search('issue')]).then((r) => ({ items: r.flat() }), (error) => ({ error }));

  const engines = await Promise.all(model.engines.map(async (engine) => {
    const base = { id: engine.id, label: engine.label, url: engine.host === 'codeberg' ? `https://codeberg.org/${engine.repo}` : engine.host === 'hf' ? `https://huggingface.co/${engine.author}` : `https://github.com/${engine.repo}` };
    try {
      let entries;
      if (engine.host === 'hf') {
        entries = (await getJson(`https://huggingface.co/api/models?author=${engine.author}&search=${encodeURIComponent(model.term)}&limit=50`))
          .map((m) => ({ title: m.id, url: `https://huggingface.co/${m.id}`, kind: 'files', state: 'published' }));
      } else if (engine.host === 'codeberg') {
        entries = (await getJson(`https://codeberg.org/api/v1/repos/${engine.repo}/issues?state=all&limit=50&q=${encodeURIComponent(model.term)}`)).map((i) => toEntry(i, model.term)).filter(Boolean);
      } else {
        if (found.error) throw found.error;
        entries = found.items.filter((i) => i.repository_url?.toLowerCase().endsWith(`/repos/${engine.repo}`.toLowerCase())).map((i) => toEntry(i, model.term)).filter(Boolean);
      }
      return { ...base, status: supportOf(entries), entries };
    } catch (error) {
      // Panne passagère : on garde ce qu'on savait, pour ne pas annoncer deux fois la même nouvelle.
      const old = before?.engines?.find((e) => e.id === engine.id);
      return { ...base, status: old?.status ?? 'none', entries: old?.entries ?? null, error: error.message.slice(0, 200) };
    }
  }));

  const files = await Promise.all(model.files.map(async (repo) => {
    try {
      const { siblings = [] } = await getJson(`https://huggingface.co/api/models/${repo}?blobs=true`);
      return { repo, names: siblings.filter((s) => /\.gguf$/i.test(s.rfilename)).map((s) => ({ name: s.rfilename, bytes: s.size ?? null })) };
    } catch (error) {
      return { repo, names: before?.files?.find((f) => f.repo === repo)?.names ?? null, error: error.message.slice(0, 200) };
    }
  }));
  engines.sort((a, b) => RANK[b.status] - RANK[a.status]);
  return { id: model.id, label: model.label, engines, files };
}

let checking = null;
export function checkSupport() {
  checking ??= (async () => {
    const at = new Date().toISOString();
    const items = [];
    for (const model of AWAITED) {
      const before = getState().supportWatch?.items?.find((i) => i.id === model.id);
      const after = await look(model, before);
      const news = newsBetween(before, after).map((n) => ({ ...n, at }));
      items.push({ ...after, news: [...news, ...(before?.news ?? [])].slice(0, NEWS_KEPT) });
    }
    update((s) => { s.supportWatch = { checkedAt: at, items }; });
    return items;
  })().finally(() => { checking = null; });
  return checking;
}

export function watchSupport() {
  const last = Date.parse(getState().supportWatch?.checkedAt ?? 0);
  const first = Math.max(90_000, EVERY_MS - (Date.now() - last));
  setTimeout(() => { checkSupport().catch(() => {}); setInterval(() => checkSupport().catch(() => {}), EVERY_MS).unref?.(); }, first).unref?.();
}
