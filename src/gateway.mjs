import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { authorize, bearerToken, extractPathKey, fingerprint, recordUsage } from './api-keys.mjs';
import { decideApproval } from './approvals.mjs';
import { displayName, modelById } from './catalog.mjs';
import { engineHeaders, setEngine } from './engine.mjs';
import { engineInUse, inFlightOf } from './idle.mjs';
import { beginRequest, endRequest, onChunk } from './metrics.mjs';
import { peerModels, peerRoute, peersWith } from './peers.mjs';
import { freeVram } from './loading.mjs';
import { followDemand, needMiB, parallelAsked } from './placement.mjs';
import { HEADROOM_MIN_MIB } from './tuner.mjs';
import { getState } from './state.mjs';

// L'endpoint OpenAI unique (/v1) que pi agent et toute autre application utilisent. Il relaie
// au moteur actif, active à la demande un autre modèle installé, et mesure chaque requête.
// Servi sur la boucle locale, et sur le réseau local quand l'utilisateur l'ouvre (clé exigée).

let activate = async () => { throw new Error('Aucun moteur'); };
let busyWith = () => null;
let gpuFree = async () => {};
export function setActivator(fn, busy = () => null, free = async () => {}) { activate = fn; busyWith = busy; gpuFree = free; }
// La voix (voice.mjs), branchée par main.mjs : /v1/audio/speech au format OpenAI, pour une autre
// machine Harn qui n'a pas ce modèle de voix (peers.mjs) ou tout autre client.
let voice = null;
export function setVoice(api) { voice = api; }
// Les images, pour les clients OpenAI (POST /v1/images/generations) : branchées par main.mjs.
let images = null;
export function setImages(api) { images = api; }
// La musique (music.mjs) : POST /v1/audio/music, et les morceaux déjà faits. Pas de format OpenAI
// pour la musique : celui de Harn (docs/music-api.md).
let music = null;
export function setMusic(api) { music = api; }
// Les combos (combo.mjs, comboRequest) : deux modèles gardés ensemble sur une carte.
// list et resolve : les combos qu'on appelle par leur nom (combo-presets.mjs).
let combos = null;
let comboList = null;
let comboResolve = null;
export function setCombos(fn, { list = null, resolve = null } = {}) { combos = fn; comboList = list; comboResolve = resolve; }

// Un combo nommé (« texte+voix ») : lancé au besoin (il peut falloir deux minutes), puis le modèle
// de lui qui servira la requête, celui de texte ou sa voix.
const isCombo = (name) => Boolean(name && combos && comboResolve?.(name));
async function viaCombo(name, kind) {
  const { members } = await combos('ensure', { name });
  const member = members.find((m) => m.kind === kind);
  if (!member) throw Object.assign(new Error(`Le combo ${name} n’a pas de ${kind === 'voice' ? 'voix' : 'modèle de texte'}`), { status: 400 });
  return member.id;
}

// Les niveaux de Qwen3.8 sont low / medium / xhigh. Le défaut du gabarit est xhigh, le plus
// bavard : sur un run long il épuise le budget de sortie en pleine réflexion et rend une
// réponse vide. On pose medium quand le client ne dit rien (décision du poste de référence).
const EFFORT = { minimal: 'low', low: 'low', medium: 'medium', high: 'xhigh', xhigh: 'xhigh', max: 'xhigh' };

const VLLM = new Set(['hyperqwen', 'radiance', 'gemma-challenge']);

// vLLM refuse (400) une requête dont prompt + max_tokens dépasse le contexte, même d'un token.
// pi ramène max_tokens à la place qui reste d'après SA estimation du prompt, qui peut être un
// peu courte : la requête était refusée et pi compactait pour rien. Le message de vLLM ne donne
// qu'une borne (« at least »), pas le vrai compte : on le demande à /tokenize (~60 ms), puis
// max_tokens = la place réelle. Rien si elle est trop petite pour une réponse : l'erreur remonte
// et le client compacte, ce qu'il doit faire.
const FIT_MARGIN = 16;
const FIT_MIN_OUTPUT = 1024;
export async function fitContext(endpoint, shaped) {
  if (!Array.isArray(shaped?.messages)) return null;
  const response = await fetch(`${endpoint}/tokenize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...engineHeaders() },
    body: JSON.stringify({ model: shaped.model, messages: shaped.messages, tools: shaped.tools, chat_template_kwargs: shaped.chat_template_kwargs, add_generation_prompt: true }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  const { count, max_model_len: context } = await response.json();
  const room = context - count - FIT_MARGIN;
  if (!(count > 0) || !(room >= FIT_MIN_OUTPUT)) return null;
  const fitted = { ...shaped };
  for (const field of ['max_tokens', 'max_completion_tokens']) if (fitted[field] != null) fitted[field] = Math.min(fitted[field], room);
  if (fitted.max_tokens == null && fitted.max_completion_tokens == null) fitted.max_tokens = room;
  return { payload: Buffer.from(JSON.stringify(fitted)), count, room };
}

export function shapeRequest(body, model) {
  const shaped = { ...body, model: model.id };
  if (model.engine !== 'strata' && model.reasoning) {
    const kwargs = { ...(body.chat_template_kwargs ?? {}) };
    const asked = body.reasoning_effort ?? body.reasoning?.effort;
    // Les niveaux que le gabarit du modèle déclare (lus sur sa fiche) : un niveau « disabled »
    // (Olala) coupe la réflexion à la place d'enable_thinking, et sans xhigh le plus haut est high.
    const levels = model.reasoningLevels ?? [];
    if (asked === 'none' || asked === 'off' || asked === 'disabled') {
      // Inkling 2 : « none » dans son échelle d'effort, enable_thinking ignoré par son gabarit.
      if (levels.includes('disabled')) kwargs.reasoning_effort = 'disabled';
      else if (levels.includes('none')) kwargs.reasoning_effort = 'none';
      else kwargs.enable_thinking = false;
    } else if (!kwargs.reasoning_effort) {
      let effort = EFFORT[asked] ?? 'medium';
      if (effort === 'xhigh' && !levels.includes('xhigh') && levels.includes('high')) effort = 'high';
      // Sans « medium » (Qwen4 : xhigh, high, low, off ; son gabarit refuse le reste et prend high par défaut).
      if (effort === 'medium' && levels.length && !levels.includes('medium') && levels.includes('high')) effort = 'high';
      kwargs.reasoning_effort = effort;
    }
    shaped.chat_template_kwargs = kwargs;
    delete shaped.reasoning_effort;
    delete shaped.reasoning;
  }
  // vLLM livre plusieurs tokens par morceau en décodage spéculatif (~2 avec DFlash2) : il donne le
  // compte exact dans chaque morceau, sinon le direct afficherait la moitié de la vitesse.
  const vllm = VLLM.has(model.engine);
  if (shaped.stream) shaped.stream_options = { include_usage: true, ...(vllm ? { continuous_usage_stats: true } : {}), ...(body.stream_options ?? {}) };
  return shaped;
}

export function modelsList() {
  const state = getState();
  const data = Object.keys(state.models).filter((id) => state.models[id].installedAt && modelById(id)).map((id) => {
    const model = modelById(id);
    return {
      id,
      object: 'model',
      owned_by: 'harn',
      created: Math.floor(new Date(state.models[id].installedAt).getTime() / 1000),
      // loaded, free : ce qu'une autre machine Harn regarde pour choisir où envoyer une requête.
      meta: { name: displayName(model), context: state.profiles[id]?.tuning?.context ?? null, vision: model.vision, reasoning: Boolean(model.reasoning),
        loaded: state.engines?.[id]?.status === 'ready', free: state.engines?.[id]?.status === 'ready' && inFlightOf(id) < (state.engines[id].slots ?? 1) },
    };
  });
  // Les combos d'ici (« texte+voix ») : appelés, ils se lancent (combo-presets.mjs).
  const now = Math.floor(Date.now() / 1000);
  const combosHere = (comboList?.() ?? []).map((c) => ({
    id: c.id, object: 'model', owned_by: 'harn', created: c.last?.at ? Math.floor(new Date(c.last.at).getTime() / 1000) : now,
    meta: { name: `Combo · ${c.name}`, combo: true, models: c.models.map((m) => m.id), context: c.context, vision: c.vision, reasoning: c.reasoning,
      loaded: c.status === 'ready', free: c.status === 'ready' },
  }));
  // Les modèles des autres machines (peers.mjs) suivent, sous le nom « modele@machine ».
  return { object: 'list', data: [...data, ...combosHere, ...peerModels()] };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
}

// lan : la requête arrive par le port ouvert au réseau. Là seulement, les pages web d'une autre
// origine sont admises (CORS) : une clé y est toujours exigée, une page ne peut pas la deviner.
// Sur la boucle locale, pas de CORS : une page web ne lit jamais une réponse de /v1.
// Le même modèle ici et sur une autre machine (ou seulement là-bas) : la requête va là où elle sera
// servie le plus tôt. Ici s'il y est chargé avec une session libre ; sinon sur une machine qui l'a
// chargé et libre ; sinon ici s'il tient sans rien décharger ; sinon sur une machine joignable.
// null : servi ici.
async function bestMachine(modelId) {
  if (!modelId || String(modelId).includes('@')) return null;
  const remotes = peersWith(modelId);
  if (!remotes.length) return null;
  const state = getState();
  const local = Boolean(state.models[modelId]?.installedAt && modelById(modelId));
  const pick = (peer) => peerRoute(`${modelId}@${peer}`);
  if (!local) return pick((remotes.find((r) => r.free) ?? remotes.find((r) => r.loaded) ?? remotes[0]).peer);
  const engine = state.engines?.[modelId];
  if (engine?.status === 'ready' && inFlightOf(modelId) < (engine.slots ?? 1)) return null;
  const freeThere = remotes.find((r) => r.free);
  if (freeThere) return pick(freeThere.peer);
  if (!engine) {
    const free = await freeVram();
    if (free === null || free - needMiB(modelById(modelId), state.profiles[modelId]?.tuning ?? {}) >= HEADROOM_MIN_MIB) return null;
    return pick((remotes.find((r) => r.loaded) ?? remotes[0]).peer);
  }
  return null;
}

// Réponses déjà relayées au moteur de chaque modèle (les autres attendent un chargement).
const relayed = new Map();
const relayedOf = (modelId) => relayed.get(modelId) ?? 0;

// La parole en flux (WebSocket /v1/audio/speech/stream de vLLM-Omni) : le texte entre au fil de
// l'eau, l'audio sort au fil de la génération. La passerelle vérifie la clé, démarre le modèle
// (?model=…, sinon la voix des agents), puis relie le client au flux du moteur, ici ou sur la
// machine reliée qui a le modèle. Les messages passent tels quels (session.config avec l'extrait
// et son texte, input.text…). Le client qui ferme coupe le flux du moteur : la génération s'arrête.
const STREAM_PATH = '/v1/audio/speech/stream';
const FORWARDED = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol'];
const refuse = (socket, status, message) => {
  socket.end(`HTTP/1.1 ${status} ${message.replace(/[\r\n]/g, ' ')}\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ error: { message } })}`);
};
export async function handleV1Upgrade(req, socket, head, { lan = false } = {}) {
  socket.on('error', () => {});
  const url = new URL(req.url, 'http://x');
  const pathKey = extractPathKey(url.pathname);
  if (pathKey.pathname !== STREAM_PATH || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return refuse(socket, 404, 'Introuvable');
  const token = pathKey.token ?? bearerToken(req.headers);
  const decision = await authorize(token, { lan });
  if (!decision.ok) {
    console.warn(`[harn] accès refusé (flux de parole) depuis ${req.socket.remoteAddress} : ${decision.message} (clé : ${fingerprint(token)})`);
    return refuse(socket, decision.status, decision.message);
  }
  if (!voice?.stream) return refuse(socket, 503, 'Pas de voix dans ce Harn');
  let target;
  try {
    // Un combo nommé : lancé au besoin, le flux va à sa voix.
    let model = url.searchParams.get('model');
    if (isCombo(model)) model = await viaCombo(model, 'voice');
    target = await voice.stream({ model, here: lan || Boolean(req.headers['x-harn-hop']) });
  } catch (error) {
    return refuse(socket, error.status ?? 500, error.message);
  }
  if (socket.destroyed) return target.release();
  const upstream = net.connect(target.port, target.host);
  const done = () => { target.release(); upstream.destroy(); socket.destroy(); };
  upstream.once('connect', () => {
    const headers = FORWARDED.filter((name) => req.headers[name]).map((name) => `${name}: ${req.headers[name]}`);
    for (const [name, value] of Object.entries(target.headers ?? {})) headers.push(`${name}: ${value}`);
    upstream.write(`GET ${target.path} HTTP/1.1\r\nhost: ${target.host}:${target.port}\r\n${headers.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.once('error', (error) => { if (!socket.destroyed && !upstream.bytesRead) refuse(socket, 502, `Le moteur de voix ne répond pas : ${error.message}`); done(); });
  upstream.once('close', done);
  socket.once('close', done);
}

export async function handleV1(req, res, url, { lan = false } = {}) {
  const cors = lan ? { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Harn-Parallel-Granted' } : {};
  if (lan && req.method === 'OPTIONS') {
    res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type, x-harn-parallel' });
    return res.end();
  }
  const pathKey = extractPathKey(url.pathname);
  url.pathname = pathKey.pathname;
  if (!url.pathname.startsWith('/v1/')) return sendJson(res, 404, { error: { message: 'Introuvable : l’API est sous /v1' } }, cors);

  const token = pathKey.token ?? bearerToken(req.headers);
  const decision = await authorize(token, { lan });
  if (!decision.ok) {
    // Sans cette trace, « ça ne marche pas côté client » ne se diagnostique pas. La clé n'y
    // figure que par son début.
    console.warn(`[harn] accès refusé ${req.method} ${pathKey.token ? '/k/<clé>' : ''}${url.pathname} depuis ${req.socket.remoteAddress} : ${decision.message} (clé : ${fingerprint(token)}, client : ${req.headers['user-agent'] ?? '?'})`);
    return sendJson(res, decision.status, { error: { message: decision.message, type: 'authentication_error', code: 'invalid_api_key' } }, { ...cors, 'WWW-Authenticate': 'Bearer realm="harn"' });
  }

  // Le pilotage : une autre machine Harn voit les demandes d'accord d'ici et les décide, sur un
  // clic dans sa propre fenêtre (peers.mjs). Seule une clé de pilotage y entre : ni une clé de
  // client, ni la clé interne (pi, le banc).
  if (url.pathname === '/v1/harn/approvals' || url.pathname.startsWith('/v1/harn/approvals/')) {
    if (!decision.key?.pilot) return sendJson(res, 403, { error: { message: 'Réservé à une clé de pilotage (npm run keys -- create --pilot "<machine>")' } }, cors);
    if (req.method === 'GET' && url.pathname === '/v1/harn/approvals') {
      const pending = (getState().approvals ?? []).filter((a) => a.status === 'pending').map(({ id, kind, title, detail, at }) => ({ id, kind, title, detail, at }));
      return sendJson(res, 200, { approvals: pending }, cors);
    }
    const asked = /^\/v1\/harn\/approvals\/([0-9a-f]{12})\/(accept|refuse)$/.exec(url.pathname);
    if (req.method !== 'POST' || !asked) return sendJson(res, 404, { error: { message: 'Introuvable' } }, cors);
    try {
      const decided = decideApproval(asked[1], asked[2] === 'accept');
      console.log(`[harn] demande « ${decided.title} » ${decided.status === 'accepted' ? 'acceptée' : decided.status === 'refused' ? 'refusée' : `en échec (${decided.error})`} depuis une autre machine (clé « ${decision.key.label} »)`);
      recordUsage(decision.key.id);
      return sendJson(res, 200, decided, cors);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }

  if (req.method === 'GET' && url.pathname === '/v1/models') return sendJson(res, 200, modelsList(), cors);
  // Ce qu'un autre Harn regarde à chaque relevé : la voix d'ici seulement, jamais celle d'un pair.
  if (req.method === 'GET' && url.pathname === '/v1/audio/voices') {
    return sendJson(res, 200, voice?.offer() ?? { installed: false, models: [], voices: [], status: null }, cors);
  }
  // Les morceaux du dossier de la musique : la liste (avec ce que le modèle a choisi), puis chacun.
  if (req.method === 'GET' && url.pathname.startsWith('/v1/audio/music')) {
    if (!music) return sendJson(res, 503, { error: { message: 'Pas de musique dans ce Harn' } }, cors);
    try {
      if (url.pathname === '/v1/audio/music') return sendJson(res, 200, { data: await music.list({ limit: Math.min(200, Number(url.searchParams.get('limit')) || 30) }) }, cors);
      const name = /^\/v1\/audio\/music\/files\/([^/]+)$/.exec(url.pathname)?.[1];
      if (!name) return sendJson(res, 404, { error: { message: 'Introuvable : /v1/audio/music ou /v1/audio/music/files/<nom>' } }, cors);
      const found = await music.file(decodeURIComponent(name));
      res.writeHead(200, { ...cors, 'content-type': found.mime, 'content-length': found.bytes.length });
      return res.end(found.bytes);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }
  if (req.method === 'GET' && url.pathname.startsWith('/v1/models/')) {
    const found = modelsList().data.find((m) => m.id === decodeURIComponent(url.pathname.slice('/v1/models/'.length)));
    return found ? sendJson(res, 200, found, cors) : sendJson(res, 404, { error: { message: 'Modèle inconnu ou non installé', type: 'invalid_request_error' } }, cors);
  }
  if (req.method === 'GET' && url.pathname === '/v1/combos') {
    if (!combos) return sendJson(res, 503, { error: { message: 'Pas de combos dans ce Harn' } }, cors);
    try {
      return sendJson(res, 200, await combos('status', { machine: url.searchParams.get('machine') }, { hopped: Boolean(req.headers['x-harn-hop']) }), cors);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }
  // Un POST sans JSON est la seule forme qu'une page web peut envoyer sans demander la permission
  // (formulaire, fetch « no-cors ») : il chargerait un modèle et occuperait la carte. Aucun client
  // OpenAI n'envoie autre chose que du JSON.
  if (req.method === 'POST' && !(req.headers['content-type'] ?? '').includes('json')) {
    return sendJson(res, 415, { error: { message: 'Corps attendu en JSON (Content-Type: application/json)' } }, cors);
  }

  let raw = await readBody(req);
  let body = null;
  if (raw.length && (req.headers['content-type'] ?? '').includes('json')) {
    try { body = JSON.parse(raw); } catch { return sendJson(res, 400, { error: { message: 'JSON invalide' } }, cors); }
  }

  // Un combo appelé par son nom : lancé au besoin, puis la requête va à son modèle de texte, ou à
  // sa voix pour /v1/audio. Avant le choix de la machine : un combo d'ici est servi ici.
  if (url.pathname !== '/v1/images/generations' && isCombo(body?.model)) {
    try {
      body = { ...body, model: await viaCombo(body.model, url.pathname.startsWith('/v1/audio/') ? 'voice' : 'text') };
      raw = Buffer.from(JSON.stringify(body));
    } catch (error) {
      return sendJson(res, error.status ?? 503, { error: { message: error.message } }, cors);
    }
  }

  // Les images, au format d'OpenAI : la description, la taille, l'image en base64. Le modèle
  // d'images est chargé pour la demande (la carte lui est prêtée), puis rendu au modèle de texte.
  if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
    if (!images) return sendJson(res, 503, { error: { message: 'Pas d’images dans ce Harn' } }, cors);
    const prompt = String(body?.prompt ?? '').trim();
    if (!prompt) return sendJson(res, 400, { error: { message: 'prompt : la description de l’image', type: 'invalid_request_error' } }, cors);
    if (body?.response_format && body.response_format !== 'b64_json') return sendJson(res, 400, { error: { message: 'Seul response_format « b64_json » est servi', type: 'invalid_request_error' } }, cors);
    let width = 1024, height = 1024;
    if (body?.size && body.size !== 'auto') {
      const m = /^(\d+)x(\d+)$/.exec(String(body.size));
      if (!m) return sendJson(res, 400, { error: { message: 'size : LARGEURxHAUTEUR, ex. 1024x1024', type: 'invalid_request_error' } }, cors);
      [width, height] = [Number(m[1]), Number(m[2])];
    }
    const n = Math.min(Math.max(1, Number(body?.n ?? 1) || 1), 4);
    try {
      const data = [];
      let made = null;
      for (let i = 0; i < n; i++) {
        made = await images.generate({ model: body?.model || null, prompt, negative: body?.negative_prompt ?? null, width, height, seed: body?.seed ?? null });
        data.push({ b64_json: made.b64, revised_prompt: prompt });
      }
      return sendJson(res, 200, { created: Math.floor(Date.now() / 1000), data, model: made.model, size: `${made.width}x${made.height}`, seed: made.seed, seconds: made.seconds, warnings: made.warnings ?? [] }, cors);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }

  // La musique : un morceau, ou une piste posée sur un morceau existant. Le serveur de musique est
  // démarré au besoin (la carte lui est prêtée) et reste chargé dix minutes pour la suite.
  if (req.method === 'POST' && url.pathname === '/v1/audio/music') {
    if (!music) return sendJson(res, 503, { error: { message: 'Pas de musique dans ce Harn' } }, cors);
    try {
      const made = await music.generate(body ?? {}, { who: decision.key?.label ?? 'api' });
      const { file, ...record } = made;
      const audio = body?.return_audio === false ? null : (await readFile(file)).toString('base64');
      return sendJson(res, 200, { ...record, url: `/v1/audio/music/files/${encodeURIComponent(made.name)}`, ...(audio ? { audio_b64: audio } : {}) }, cors);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }

  // Un combo : plan (sans rien charger), start, stop. Refusé (409) quand il ne tient pas, avec
  // le plan qui dit ce qui manque.
  const comboAction = /^\/v1\/combos\/(plan|start|stop)$/.exec(url.pathname)?.[1];
  if (req.method === 'POST' && comboAction) {
    if (!combos) return sendJson(res, 503, { error: { message: 'Pas de combos dans ce Harn' } }, cors);
    try {
      return sendJson(res, 200, await combos(comboAction, body ?? {}, { hopped: Boolean(req.headers['x-harn-hop']) }), cors);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message }, ...(error.plan ? { plan: error.plan } : {}) }, cors);
    }
  }

  // La voix. Venue d'une autre machine (réseau local ou X-Harn-Hop) : servie avec celle d'ici.
  if (req.method === 'POST' && /^\/v1\/audio\/(speech|start)$/.test(url.pathname)) {
    if (!voice) return sendJson(res, 503, { error: { message: 'Pas de voix dans ce Harn' } }, cors);
    const here = lan || Boolean(req.headers['x-harn-hop']);
    try {
      if (url.pathname.endsWith('/start')) {
        await voice.start({ here, model: body?.model ?? null });
        return sendJson(res, 200, { ok: true }, cors);
      }
      if (body?.response_format && body.response_format !== 'opus') return sendJson(res, 400, { error: { message: 'Seul response_format « opus » est servi (messages vocaux Ogg/Opus)' } }, cors);
      // model, voice, language : facultatifs (le choix des agents sinon). ref_audio et ref_text :
      // la voix clonée d'une autre machine, pour un modèle qui imite un extrait.
      const options = { model: body?.model ?? null, voice: body?.voice ?? null, language: body?.language ?? null, ref_audio: body?.ref_audio ?? null, ref_text: body?.ref_text ?? null };
      const audio = await voice.speak(body?.input, Object.fromEntries(Object.entries(options).filter(([, value]) => value !== null)), { here });
      res.writeHead(200, { ...cors, 'content-type': 'audio/ogg', 'content-length': audio.length });
      return res.end(audio);
    } catch (error) {
      return sendJson(res, error.status ?? 500, { error: { message: error.message } }, cors);
    }
  }

  // Un modèle d'une autre machine (« modele@pc2 ») : relayé tel quel, elle le charge elle-même.
  // Rien ne bouge ici : ni la carte, ni le modèle actif.
  const generative = body && /\/(chat\/)?completions$/.test(url.pathname);
  // Venue d'une autre machine Harn : servie ici, jamais renvoyée (pas d'aller-retour).
  const hopped = Boolean(req.headers['x-harn-hop']);
  const route = peerRoute(body?.model) ?? (hopped ? null : await bestMachine(body?.model));
  if (route) {
    return relay(req, res, {
      target: `${route.peer.url}${url.pathname.slice('/v1'.length)}${url.search}`,
      headers: { ...route.headers, 'X-Harn-Hop': '1', ...(req.headers['x-harn-parallel'] ? { 'X-Harn-Parallel': req.headers['x-harn-parallel'] } : {}) },
      payload: Buffer.from(JSON.stringify({ ...body, model: route.remoteId })),
      measure: generative ? { model: `${route.remoteId}@${route.peer.id}`, endpoint: route.peer.url, engine: 'peer' } : null,
      unreachable: `Machine « ${route.peer.name} » injoignable`,
      decision, cors,
    });
  }

  // Le modèle demandé : s'il est installé mais pas chargé, on le charge (une requête suffit
  // à basculer). Un nom inconnu tombe sur le modèle actif, comme un serveur mono-modèle.
  const state = getState();
  let modelId = state.active?.modelId ?? null;
  if (body?.model && state.models[body.model]?.installedAt) modelId = body.model;
  if (!modelId) return sendJson(res, 503, { error: { message: 'Aucun modèle installé pour l’instant.' } }, cors);
  // Une image ou le démarrage de la voix rendent la carte d'eux-mêmes : on attend.
  if (/^(image|voice):/.test(String(busyWith() ?? ''))) await gpuFree();
  const busy = busyWith();
  if (busy && busy !== modelId) {
    return sendJson(res, 503, { error: { message: `Harn mesure le modèle « ${busy} » : la carte graphique est occupée. Réessayez dans quelques minutes.` } }, { ...cors, 'Retry-After': '60' });
  }
  // Le moteur sert jusqu'à la fin de la réponse : pas de déchargement (inactivité, place pour un
  // autre modèle) d'ici là.
  res.once('close', engineInUse(modelId));
  // Plus de demandes en même temps que de sessions : le moteur en reçoit plus, à un moment où il
  // ne répond à personne (placement.mjs). Sinon la requête attend son tour dans le moteur.
  // Le client peut annoncer d'avance combien de sessions il lui faut (X-Harn-Parallel: N, 4 au plus).
  const resize = followDemand(modelId, inFlightOf(modelId), relayedOf(modelId), activate, parallelAsked(req.headers['x-harn-parallel']));
  if (resize) await resize.catch(() => {});
  // Pas chargé : on le charge, à côté des autres s'il tient (placement.mjs).
  if (getState().engines?.[modelId]?.status !== 'ready') {
    try { await activate(modelId); } catch (error) { return sendJson(res, error.status ?? 503, { error: { message: error.message } }, { ...cors, ...(error.status === 503 ? { 'Retry-After': '30' } : {}) }); }
  }
  // Partie au moteur : un rechargement pour plus de sessions attendra qu'elle finisse.
  relayed.set(modelId, relayedOf(modelId) + 1);
  res.once('close', () => relayed.set(modelId, relayedOf(modelId) - 1));
  const active = getState().engines[modelId];
  if (active?.status !== 'ready') return sendJson(res, 503, { error: { message: 'Le moteur de ce modèle vient de s’arrêter : réessayez' } }, { ...cors, 'Retry-After': '5' });
  // Le dernier modèle servi devient celui affiché comme actif.
  if (getState().active?.modelId !== modelId) setEngine(modelId, { lastUse: Date.now() }, { focus: true });
  const model = modelById(modelId);
  // Seul llama-server a /slots ; les autres sont suivis par morceaux, puis par l'usage final.
  const engine = ['strata', 'hyperqwen', 'radiance', 'gemma-challenge', 'ink2', 'lfm3', 'strata-inkling', 'radiance-native'].includes(model.engine) ? model.engine : 'llama';
  const shaped = generative ? shapeRequest(body, model) : null;
  return relay(req, res, {
    target: `${active.endpoint}${url.pathname}${url.search}`,
    headers: engineHeaders(),
    payload: generative ? Buffer.from(JSON.stringify(shaped)) : raw,
    // vLLM : prompt + max_tokens au-delà du contexte → max_tokens ramené à la place réelle, une fois.
    fit: generative && VLLM.has(model.engine) ? async () => {
      const fitted = await fitContext(active.endpoint, shaped);
      if (fitted) console.log(`[harn] ${modelId} : max_tokens ramené à ${fitted.room} (prompt de ${fitted.count} tokens, plus long que l'estimation du client)`);
      return fitted?.payload ?? null;
    } : null,
    measure: generative ? { model: modelId, endpoint: active.endpoint, engine } : null,
    unreachable: 'Moteur injoignable',
    decision, cors,
    // Ce que le client a réellement : le plafond (4) et la place sur la carte peuvent donner moins
    // que X-Harn-Parallel. Vaut pour cette machine seulement.
    granted: active.slots ?? 1,
  });
}

// Relaie la requête vers target (le moteur d'ici ou une autre machine) octet pour octet, en
// lisant au passage les compteurs pour le direct et l'historique.
async function relay(req, res, { target, headers, payload, measure, unreachable, decision, cors, granted = null, fit = null }) {
  const request = measure ? beginRequest({ ...measure, client: req.headers['user-agent'] ?? 'client', key: decision.key?.label ?? null }) : null;

  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });

  const send = (body) => fetch(target, {
    method: req.method,
    headers: { 'Content-Type': req.headers['content-type'] ?? 'application/json', ...headers },
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
    signal: controller.signal,
  });
  let upstream;
  try {
    upstream = await send(payload);
    // Prompt + max_tokens au-delà du contexte (vLLM) : renvoyée une fois avec la place réelle.
    if (upstream.status === 400 && fit) {
      const text = await upstream.text();
      const fitted = /maximum context length/i.test(text) ? await fit().catch(() => null) : null;
      if (fitted) upstream = await send(fitted);
      else {
        if (request) await endRequest(request, { error: 'HTTP 400' });
        res.writeHead(400, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', ...cors });
        return res.end(text);
      }
    }
  } catch (error) {
    if (request) await endRequest(request, { error: error.message });
    return sendJson(res, 502, { error: { message: `${unreachable} : ${error.message}` } }, cors);
  }

  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    // Sessions accordées : celles du moteur d'ici, ou celles qu'a accordées l'autre machine.
    ...(granted ? { 'X-Harn-Parallel-Granted': String(granted) } : upstream.headers.get('x-harn-parallel-granted') ? { 'X-Harn-Parallel-Granted': upstream.headers.get('x-harn-parallel-granted') } : {}),
    'Cache-Control': 'no-cache',
    // « Carte occupée » chez l'autre machine : le client sait quand réessayer.
    ...(upstream.headers.get('retry-after') ? { 'Retry-After': upstream.headers.get('retry-after') } : {}),
    ...cors,
  });

  if (!request) {
    for await (const chunk of upstream.body) res.write(chunk);
    return res.end();
  }

  // On relaie octet pour octet, en lisant au passage les compteurs du moteur.
  let timings = null;
  let usage = null;
  let finish = null;   // « length » : réponse coupée à la limite de sortie (voir output-budget.mjs)
  let buffer = '';
  const decoder = new TextDecoder();
  const streaming = (upstream.headers.get('content-type') ?? '').includes('event-stream');
  let error = null;
  try {
    for await (const chunk of upstream.body) {
      res.write(chunk);
      const text = decoder.decode(chunk, { stream: true });
      if (!streaming) { buffer += text; continue; }
      buffer += text;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        try {
          const event = JSON.parse(line.slice(5));
          if (event.timings) timings = event.timings;
          if (event.usage) usage = event.usage;
          if (event.choices?.[0]?.finish_reason) finish = event.choices[0].finish_reason;
          if (event.choices?.[0]?.delta && Object.keys(event.choices[0].delta).length) onChunk(request, event.usage?.completion_tokens ?? null);
        } catch { /* ligne partielle : ignorée */ }
      }
    }
    if (!streaming) {
      try {
        const parsed = JSON.parse(buffer);
        timings = parsed.timings ?? null;
        usage = parsed.usage ?? null;
        finish = parsed.choices?.[0]?.finish_reason ?? null;
      } catch { /* réponse non JSON */ }
    }
  } catch (caught) {
    error = controller.signal.aborted ? 'annulée par le client' : caught.message;
  }
  if (upstream.status >= 400) error ??= `HTTP ${upstream.status}`;
  res.end();
  await endRequest(request, { timings, usage, error, finish });
  if (decision.key) recordUsage(decision.key.id, timings?.predicted_n ?? usage?.completion_tokens ?? request.decoded);
}
