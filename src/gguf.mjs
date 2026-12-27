import { open } from 'node:fs/promises';

// Lecture des métadonnées d'un GGUF distant sans le télécharger : l'en-tête est au début du
// fichier, on le lit par requêtes HTTP partielles (Range). Il dit l'architecture exacte :
// couches, têtes KV, couches d'attention pleine (modèles hybrides), experts, tête MTP.

const TYPE = { U8: 0, I8: 1, U16: 2, I16: 3, U32: 4, I32: 5, F32: 6, BOOL: 7, STRING: 8, ARRAY: 9, U64: 10, I64: 11, F64: 12 };
const SIZE = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class NeedMore extends Error {}

class Reader {
  constructor(buffer) { this.buf = buffer; this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength); this.pos = 0; }
  need(n) { if (this.pos + n > this.buf.length) throw new NeedMore(); }
  u32() { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  u64() { this.need(8); const v = Number(this.view.getBigUint64(this.pos, true)); this.pos += 8; return v; }
  string() { const n = this.u64(); this.need(n); const s = this.buf.subarray(this.pos, this.pos + n).toString('utf8'); this.pos += n; return s; }
  scalar(type) {
    this.need(SIZE[type]);
    const v = this.view;
    const p = this.pos;
    this.pos += SIZE[type];
    switch (type) {
      case TYPE.U8: return v.getUint8(p);
      case TYPE.I8: return v.getInt8(p);
      case TYPE.U16: return v.getUint16(p, true);
      case TYPE.I16: return v.getInt16(p, true);
      case TYPE.U32: return v.getUint32(p, true);
      case TYPE.I32: return v.getInt32(p, true);
      case TYPE.F32: return v.getFloat32(p, true);
      case TYPE.BOOL: return v.getUint8(p) !== 0;
      case TYPE.U64: return Number(v.getBigUint64(p, true));
      case TYPE.I64: return Number(v.getBigInt64(p, true));
      case TYPE.F64: return v.getFloat64(p, true);
      default: throw new Error(`type GGUF inconnu ${type}`);
    }
  }
  value(type) {
    if (type === TYPE.STRING) return this.string();
    if (type !== TYPE.ARRAY) return this.scalar(type);
    const inner = this.u32();
    const count = this.u64();
    // Les grands tableaux (vocabulaire) ne servent pas : on les saute sans les garder.
    if (count > 4096) {
      if (inner === TYPE.STRING) for (let i = 0; i < count; i += 1) { const n = this.u64(); this.need(n); this.pos += n; }
      else { this.need(SIZE[inner] * count); this.pos += SIZE[inner] * count; }
      return { skipped: count };
    }
    const out = [];
    for (let i = 0; i < count; i += 1) out.push(this.value(inner));
    return out;
  }
}

function parse(buffer) {
  const r = new Reader(buffer);
  r.need(4);
  if (buffer.subarray(0, 4).toString('latin1') !== 'GGUF') throw new Error('Ce fichier n’est pas un GGUF');
  r.pos = 4;
  const version = r.u32();
  const tensors = r.u64();
  const count = r.u64();
  const meta = {};
  for (let i = 0; i < count; i += 1) {
    const key = r.string();
    const type = r.u32();
    meta[key] = r.value(type);
  }
  // La table des tenseurs suit : nom, dimensions, type, position. La taille d'un tenseur = l'écart jusqu'au
  // suivant (le dernier reste inconnu). Sert à peser la table n-gram de Qwen4 quand elle est dans le même
  // fichier que le reste (orcarouter, Mix-33G : 10,7 Gio sur 30,8).
  const offsets = [];
  for (let i = 0; i < tensors; i += 1) {
    const name = r.string();
    const dims = r.u32();
    r.need(8 * dims + 12);
    r.pos += 8 * dims + 4;
    offsets.push([r.u64(), name]);
  }
  offsets.sort((a, b) => a[0] - b[0]);
  const tensorBytes = Object.fromEntries(offsets.slice(0, -1).map(([at, name], i) => [name, offsets[i + 1][0] - at]));
  return { version, tensors, meta, tensorBytes, lastTensor: offsets.at(-1)?.[1] ?? null };
}

export async function readGgufMetadata(url, headers = {}) {
  let size = 4 * 1024 * 1024;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await fetch(url, { headers: { 'User-Agent': 'harn', ...headers, Range: `bytes=0-${size - 1}` }, redirect: 'follow' });
    if (!response.ok && response.status !== 206) throw new Error(`Lecture de l’en-tête refusée (${response.status})`);
    const buffer = Buffer.from(await response.arrayBuffer());
    try {
      return parse(buffer);
    } catch (error) {
      if (!(error instanceof NeedMore) || buffer.length < size) throw error;
      size *= 2;
    }
  }
  throw new Error('En-tête GGUF trop grand');
}

// Le même en-tête, lu dans un fichier déjà sur le disque : seul le début est chargé, jamais le
// fichier entier.
export async function readGgufFile(file) {
  const handle = await open(file, 'r');
  try {
    const { size: total } = await handle.stat();
    for (let size = 4 * 1024 * 1024; size <= 256 * 1024 * 1024; size *= 2) {
      const buffer = Buffer.alloc(Math.min(size, total));
      await handle.read(buffer, 0, buffer.length, 0);
      try {
        return parse(buffer);
      } catch (error) {
        if (!(error instanceof NeedMore) || buffer.length === total) throw error;
      }
    }
  } finally {
    await handle.close();
  }
  throw new Error('En-tête GGUF trop grand');
}

function templateEfforts(template) {
  const list = typeof template === 'string' ? template.match(/reasoning_effort\s+not\s+in\s*[([]([^)\]]*)[)\]]/)?.[1] : null;
  const levels = list ? [...list.matchAll(/['"]([a-z]+)['"]/g)].map((m) => m[1]) : [];
  return levels.length ? levels : null;
}

// Ce qui compte pour l'inférence, tiré des métadonnées.
export function profileFromMetadata({ meta, tensorBytes = {} }) {
  const arch = meta['general.architecture'];
  const get = (key) => meta[`${arch}.${key}`];
  const layers = get('block_count') ?? 0;
  const keyLength = get('attention.key_length') ?? (get('embedding_length') && get('attention.head_count') ? get('embedding_length') / [].concat(get('attention.head_count'))[0] : 128);
  const valueLength = get('attention.value_length') ?? keyLength;
  const kvHeads = get('attention.head_count_kv');
  // Couches qui portent un cache KV : toutes, sauf dans les hybrides (attention linéaire
  // entre deux couches d'attention pleine) et quand les têtes KV sont données couche par couche.
  // Fenêtre glissante donnée couche par couche (Gemma 3/4) : ces couches ne gardent que les
  // derniers milliers de tokens, un coût fixe ; seules les couches d'attention pleine suivent le contexte.
  const swa = get('attention.sliding_window') ? get('attention.sliding_window_pattern') : null;
  // Couches en boucle (Inkling 2 : les couches 6 à 17 passent trois fois, poids partagés) : chaque
  // passage garde son propre cache, une couche de la boucle compte autant de fois qu'elle est jouée.
  const loopCount = get('loop.count') ?? 1;
  const passes = (i) => (loopCount > 1 && i >= (get('loop.start') ?? 0) && i < (get('loop.end') ?? 0) ? loopCount : 1);
  let kvSum;
  if (Array.isArray(swa)) kvSum = swa.reduce((sum, sliding, i) => sum + (sliding ? 0 : ((Array.isArray(kvHeads) ? kvHeads[i] : kvHeads ?? 8) || 0) * passes(i)), 0);
  else if (Array.isArray(kvHeads)) kvSum = kvHeads.reduce((sum, n, i) => sum + (n || 0) * passes(i), 0);
  else {
    const interval = get('full_attention_interval');
    const attnLayers = interval ? Math.ceil(layers / interval) : layers;
    kvSum = attnLayers * (kvHeads ?? 8);
  }
  // MLA (DeepSeek, Kimi, Xing4…) : une seule tête latente par couche, K = latent + RoPE, et V lu
  // dans K. Compter K + V doublerait le cache et ferait croire que f16 ne tient pas.
  const f16PerToken = get('attention.kv_lora_rank') ? kvSum * keyLength * 2 : kvSum * (keyLength + valueLength) * 2;
  const experts = get('expert_count') ?? 0;
  const used = get('expert_used_count') ?? 0;
  return {
    arch,
    name: meta['general.name'] ?? null,
    sizeLabel: meta['general.size_label'] ?? null,
    layers,
    contextLength: get('context_length') ?? null,
    experts,
    expertsUsed: used,
    mtp: (get('nextn_predict_layers') ?? 0) > 0,
    // La règle de découpage du tokeniseur (« qwen35 », « qwen4 »…) : un moteur qui ne la connaît pas
    // refuse le modèle (Strata) ou le lirait de travers.
    tokenizerPre: meta['tokenizer.ggml.pre'] ?? null,
    // q8_0 = 34 octets pour 32 valeurs, q4_0 = 18 : rapports à f16 (64 octets).
    // La table n-gram (Qwen4 : per_layer_token_embd) quand elle est dans ce fichier : elle reste en RAM.
    ngramTableBytes: tensorBytes['per_layer_token_embd.weight'] ?? null,
    // Les niveaux de réflexion que le gabarit accepte, quand il les liste (Qwen4 : « reasoning_effort not in
    // ('xhigh', 'high', 'low', 'off') » puis raise_exception) : envoyer « medium » le ferait échouer (erreur 500).
    reasoningLevels: templateEfforts(meta['tokenizer.chat_template']),
    kvBytesPerToken: { f16: Math.round(f16PerToken), q8_0: Math.round(f16PerToken * 34 / 64), q4_0: Math.round(f16PerToken * 18 / 64) },
  };
}
