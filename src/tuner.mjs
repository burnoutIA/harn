import { engineHeaders } from './engine.mjs';
import { sampleGpu } from './hardware.mjs';

// La mesure d'une variante déjà chargée. Règles du poste de référence :
// - plusieurs charges et leur moyenne harmonique : l'optimum MTP n'est pas le même en code et
//   en prose, et le type de KV ne se départage qu'en profondeur (pente f16 deux fois plus
//   faible que q8_0 sur le build officiel) ;
// - les compteurs du moteur (timings), jamais le comptage des événements SSE ;
// - une passe d'échauffement, l'échantillonnage du modèle (celui de l'usage réel), une graine par
//   passage, longueur de sortie fixe. Pas de glouton : en glouton, une fois sa réponse finie
//   (ignore_eos), le modèle répète en boucle et l'anticipation devine tout (R9700, Qwen3.8-27B :
//   92 % d'acceptation en code glouton contre 84 % à température 1). Pas de graine commune aux
//   passages : le second réécrirait mot pour mot le premier, et un brouillon n-gramme, qui se
//   souvient de la réponse précédente, la recopierait (324 tok/s mesurés au lieu de ~116) ;
// - l'état P relevé pendant la génération : en P3 la mesure est fausse.

export const HEADROOM_MIN_MIB = 1536;
// Un modèle que son moteur règle (fichiers ATX sous llamAmpere) remplit la carte par conception, son KV
// presque rien : Qwen4 ATX sur une 3090 laisse 1 316 Mio libres à 150k et 1 581 à 54k. Exiger 1,5 Gio
// coupait le contexte de deux tiers pour ~260 Mio ; 1 Gio suffit au bureau.
export const headroomMinFor = (model) => (model?.selfTuned ? 1024 : HEADROOM_MIN_MIB);

function codeBlocks(count) {
  const blocks = [];
  for (let i = 0; i < count; i += 1) {
    blocks.push(`export interface Order${i} { id: string; customer: string; items: Array<{ sku: string; qty: number; price: number }>; status: 'new' | 'paid' | 'shipped'; createdAt: Date }
export function total${i}(order: Order${i}): number {
  return order.items.reduce((sum, item) => sum + item.qty * item.price, 0);
}
export function isLate${i}(order: Order${i}, now: Date): boolean {
  const days = (now.getTime() - order.createdAt.getTime()) / 86_400_000;
  return order.status !== 'shipped' && days > ${3 + (i % 5)};
}`);
  }
  return blocks.join('\n\n');
}

const ASK_CODE = 'Écris un module complet qui regroupe ces commandes par client, calcule les totaux, détecte les retards et exporte un rapport JSON, avec tests unitaires.';

export const WORKLOADS = {
  code: {
    label: 'Code',
    messages: [
      { role: 'system', content: 'Tu es un développeur TypeScript senior. Réponds uniquement avec du code.' },
      { role: 'user', content: `${codeBlocks(24)}\n\n${ASK_CODE}` },
    ],
  },
  prose: {
    label: 'Texte',
    messages: [{ role: 'user', content: 'Explique en détail, pour un public non technique, comment une IA locale génère du texte mot après mot, ce qui la rend rapide ou lente sur un ordinateur, et comment choisir un modèle. Fais un texte long et structuré.' }],
  },
  // ~32k tokens lus puis une réponse courte : la charge d'un agent dont la conversation grossit.
  // C'est là que certains modèles s'effondrent (Xing4 : 99 tok/s à vide, 48 à 55k).
  depth: {
    label: 'Profondeur',
    maxTokens: 128,
    messages: [
      { role: 'system', content: 'Tu es un développeur TypeScript senior. Réponds uniquement avec du code.' },
      { role: 'user', content: `${codeBlocks(208)}\n\n${ASK_CODE}` },
    ],
  },
  // ~94k tokens lus : là où le type de KV se départage (l'attention lit tout le KV à chaque token).
  long: {
    label: 'Contexte ~94k',
    maxTokens: 256,
    messages: [
      { role: 'system', content: 'Tu es un développeur TypeScript senior. Réponds uniquement avec du code.' },
      { role: 'user', content: `${codeBlocks(600)}\n\n${ASK_CODE}` },
    ],
  },
  // ~20k tokens de contexte : là où la pente de l'attention sur le KV se voit.
  deep: {
    label: 'Contexte long',
    messages: [
      { role: 'system', content: 'Tu es un développeur TypeScript senior. Réponds uniquement avec du code.' },
      { role: 'user', content: `${codeBlocks(120)}\n\n${ASK_CODE}` },
    ],
  },
};

// En flux : llama-server donne ses timings dans le dernier événement ; les moteurs qui n'en ont pas
// (vLLM, Strata) sont chronométrés au premier token, sinon la lecture d'un prompt de 32k compterait
// dans la génération (4,6 tok/s affichés pour ~80 réels avec HyperQwen).
async function complete(endpoint, model, messages, maxTokens, { sampling = null, seed = 42 } = {}) {
  const startedAt = Date.now();
  const response = await fetch(`${endpoint}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...engineHeaders() },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens,
      temperature: sampling?.temperature ?? 1,
      ...(sampling ? { top_p: sampling.top_p, top_k: sampling.top_k, min_p: sampling.min_p } : {}),
      seed,
      ignore_eos: true,
      stream: true,
      stream_options: { include_usage: true },
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!response.ok) throw new Error(`Banc : HTTP ${response.status} ${await response.text().catch(() => '')}`.slice(0, 300));
  let timings = null;
  let usage = null;
  let firstAt = null;
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      try {
        const event = JSON.parse(line.slice(5));
        if (event.timings) timings = event.timings;
        if (event.usage) usage = event.usage;
        const delta = event.choices?.[0]?.delta;
        if (firstAt === null && (delta?.content || delta?.reasoning_content || delta?.reasoning)) firstAt = Date.now();
      } catch { /* ligne partielle : ignorée */ }
    }
  }
  const endedAt = Date.now();
  if (!timings && usage && firstAt !== null && endedAt > firstAt) {
    timings = {
      predicted_n: usage.completion_tokens,
      predicted_per_second: (usage.completion_tokens - 1) / ((endedAt - firstAt) / 1000),
      prompt_n: usage.prompt_tokens,
      prompt_per_second: usage.prompt_tokens / ((firstAt - startedAt) / 1000),
      // Chronométré ici, pas compté par le moteur : la mesure reste marquée « estimée ».
      estimated: true,
    };
  }
  return { timings, usage };
}

// Moyenne harmonique pondérée : le temps total pour produire chaque charge selon son poids.
export function weightedHarmonic(results, weights = {}) {
  const w = (r) => weights[r.workload] ?? 1;
  return results.reduce((sum, r) => sum + w(r), 0) / results.reduce((sum, r) => sum + w(r) / r.tps, 0);
}

// Ce que l'utilisateur fait surtout : la moyenne du banc pèse code et texte en conséquence. La
// profondeur compte toujours (la charge d'un agent dont la conversation grossit).
export const USAGE_WEIGHTS = {
  code: { code: 0.7, prose: 0.3, depth: 0.5, long: 0.5, deep: 0.5 },
  balanced: { code: 0.5, prose: 0.5, depth: 0.5, long: 0.5, deep: 0.5 },
  prose: { code: 0.3, prose: 0.7, depth: 0.5, long: 0.5, deep: 0.5 },
};

// Le bruit d'une mesure : la carte varie de quelques pour cent d'une session à l'autre (MTP2 et
// MTP3 ont échangé leur place entre deux bancs, à 2 % près). En dessous, on garde ce qu'on a.
export const NOISE = 0.03;
export function isBetter(candidate, current) {
  if (!candidate.ok || candidate.error) return false;
  if (!current || current.error) return true;
  const margin = Math.max(NOISE, candidate.spread ?? 0, current.spread ?? 0);
  if (candidate.tps > current.tps * (1 + margin)) return true;
  // Dominance : meilleur de plus que le bruit en moyenne pondérée, sans recul au-delà du bruit sur
  // aucune des charges mesurées des deux côtés. Une anticipation à forte variance (DFlash2 n=7 : ±30 %
  // d'un passage à l'autre à température 1, selon le texte tiré) ne passerait jamais la marge de sa
  // propre dispersion, même à +22 % en code et à égalité en prose.
  const theirs = new Map((current.workloads ?? []).map((w) => [w.workload, w.tps]));
  const shared = (candidate.workloads ?? []).filter((w) => theirs.has(w.workload));
  if (shared.length < 2 || shared.length !== theirs.size) return false;
  if (candidate.tps > current.tps * (1 + NOISE) && shared.every((w) => w.tps >= theirs.get(w.workload) * (1 - NOISE))) return true;
  // Net gain pondéré (≥ 10 %) contre un recul limité (≤ 10 %) sur une charge : on gagne plus qu'on ne perd
  // (Uncensored Q4_K_M : +14 % pondéré, code +33 %, prose −4,5 %).
  return candidate.tps > current.tps * 1.10 && shared.every((w) => w.tps >= theirs.get(w.workload) * 0.90);
}

// runs : chaque charge mesurée plusieurs fois, la moyenne gardée et l'écart noté (la profondeur,
// et la charge longue, longues à lire, une seule fois). sampling : celui du modèle (catalogue) ; sans, température 1.
// fresh : relance le moteur avant chaque nouveau passage d'une même charge (brouillon n-gramme, qui
// se souvient de la réponse précédente au même prompt).
export async function measure(endpoint, modelId, { workloads = ['code', 'prose'], maxTokens = 384, runs = 2, weights = {}, sampling = null, fresh = null, onProgress = () => {} } = {}) {
  const warmup = () => complete(endpoint, modelId, [{ role: 'user', content: 'Bonjour' }], 16, { sampling });
  await warmup();
  const results = [];
  const pstates = new Set();
  for (const id of workloads) {
    const workload = WORKLOADS[id];
    onProgress(workload.label);
    // L'état P ne compte que si la carte travaille vraiment (au repos elle est en P8, c'est normal).
    const watcher = setInterval(async () => { const gpu = await sampleGpu(); if (gpu && gpu.util >= 50) pstates.add(gpu.pstate); }, 1500);
    const samples = [];
    try {
      // Deux passages trop éloignés (> 25 %) : deux de plus, la moyenne de deux graines ne vaut rien
      // quand l'une fait recopier le prompt au brouillon (Ornith 9B, n-gramme : ~280 et ~140 tok/s).
      const spreadOf = () => (Math.max(...samples.map((x) => x.tps)) - Math.min(...samples.map((x) => x.tps))) / (samples.reduce((a, x) => a + x.tps, 0) / samples.length);
      let count = ['depth', 'long'].includes(id) ? 1 : runs;
      for (let run = 0; run < count; run += 1) {
        if (fresh && run > 0) { await fresh(); await warmup(); }
        const started = Date.now();
        const answer = await complete(endpoint, modelId, workload.messages, workload.maxTokens ?? maxTokens, { sampling, seed: 42 + run });
        const t = answer.timings ?? {};
        const generated = t.predicted_n ?? answer.usage?.completion_tokens ?? workload.maxTokens ?? maxTokens;
        samples.push({
          tps: t.predicted_per_second ?? generated / ((Date.now() - started) / 1000),
          // La lecture du prompt se juge au premier passage : ensuite le cache de prompt la court-circuite.
          prefillTps: t.prompt_per_second ?? null,
          // Tout le prompt, cache compris (prompt_n ne compte que la partie relue : la charge longue
          // reprend le début de la profondeur).
          promptTokens: answer.usage?.prompt_tokens ?? t.prompt_n ?? null,
          acceptance: t.draft_n ? t.draft_n_accepted / t.draft_n : null,
          estimated: !answer.timings || Boolean(t.estimated),
        });
        if (run === count - 1 && count === runs && runs >= 2 && spreadOf() > 0.25) count += 2;
      }
    } finally { clearInterval(watcher); }
    const tps = samples.reduce((sum, s) => sum + s.tps, 0) / samples.length;
    results.push({
      ...samples[0],
      workload: id,
      tps,
      spread: samples.length > 1 ? (Math.max(...samples.map((s) => s.tps)) - Math.min(...samples.map((s) => s.tps))) / tps : 0,
    });
  }
  return {
    workloads: results,
    tps: +weightedHarmonic(results, weights).toFixed(1),
    spread: Math.max(...results.map((r) => r.spread)),
    prefillTps: results[0].prefillTps ? +results[0].prefillTps.toFixed(0) : null,
    throttled: [...pstates].some((p) => /P([3-9]|1\d)/.test(p)),
    pstates: [...pstates],
  };
}
