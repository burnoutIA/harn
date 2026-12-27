import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MODELS, modelById } from '../src/catalog.mjs';
import { comboRequest } from '../src/combo.mjs';
import { besoins, estimer, valeursParToken } from '../src/estimation.mjs';
import { setGpuSampler } from '../src/hardware.mjs';
import { DIRS } from '../src/paths.mjs';
import { update } from '../src/state.mjs';

// L'estimation à la demande : des modèles inventés, dont seuls les en-têtes existent.
const MiB = 2 ** 20;

function gguf(tensors, meta) { // un en-tête GGUF, et un fichier creux de la bonne taille
  const parts = []; const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); parts.push(b); }; const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); parts.push(b); };
  const str = (s) => { u64(Buffer.byteLength(s)); parts.push(Buffer.from(s)); };
  parts.push(Buffer.from('GGUF')); u32(3); u64(tensors.length); u64(Object.keys(meta).length);
  for (const [k, v] of Object.entries(meta)) { str(k); if (typeof v === 'string') { u32(8); str(v); } else { u32(4); u32(v); } }
  let offset = 0;
  for (const [name, mib] of tensors) { str(name); u32(1); u64(1); u32(0); u64(offset); offset += mib * MiB; }
  return Buffer.concat(parts);
}

function add(id, engine, tensors, extra = {}) {
  const dir = path.join(DIRS.models, id);
  mkdirSync(dir, { recursive: true });
  const header = gguf(tensors, { 'general.architecture': 'x', 'x.block_count': 40, 'x.attention.head_count_kv': 2, 'x.attention.key_length': 256, 'x.full_attention_interval': 4 });
  writeFileSync(path.join(dir, 'm.gguf'), header);
  MODELS.push({ id, name: id, engine, files: [{ name: 'm.gguf', bytes: tensors.reduce((s, [, m]) => s + m, 0) * MiB }], contextByVram: [[0, 131072]], needs: { vramGiB: 0, ramGiB: 0 }, ...extra });
  update((s) => { s.models[id] = { installedAt: 'x' }; (s.profiles[id] ??= {}).tuning = { backend: 'vulkan', context: 131072, kv: 'q8_0', layers: 'all' }; });
  return modelById(id);
}
// Le dernier tenseur est petit : sa taille vient de celle du fichier, qui est ici creux.
const MOE = [['token_embd.weight', 500], ['blk.0.per_layer_token_embd.weight', 19000], ['blk.0.attn.weight', 3000], ['blk.0.ffn_up_exps.weight', 30000], ['output_norm.weight', 0]];
const CARD = { placeMiB: 23000, ramMiB: 60000, contextMax: 131072, floor: 16384 };

test('le cache par token se lit dans l’architecture : fenêtres, boucles, motifs', () => {
  const base = { num_key_value_heads: '2', head_dim: '128' };
  assert.equal(valeursParToken({ ...base, num_hidden_layers: '4' }), 4 * 2 * 128 * 2);
  assert.equal(valeursParToken({ ...base, num_hidden_layers: '4', layer_types: 'sliding_attention full_attention linear_attention full_attention' }), 2 * 512);
  // Inkling 2 : les couches 6 à 17 passent trois fois ; 5, 11, 17 et 23 sont pleines.
  const local = Array.from({ length: 24 }, (_, i) => i).filter((i) => (i + 1) % 6).join(' ');
  assert.equal(valeursParToken({ ...base, num_hidden_layers: '24', local_layer_ids: local, 'loop_config.core_start': '6', 'loop_config.core_end': '18', 'loop_config.num_passes': '3' }), 8 * 512);
  assert.equal(valeursParToken({ n_layers: 4, n_kv_heads: 1, head_dim: 256, hybrid_layer_pattern: 'M*E*' }), 2 * 512);
  assert.equal(valeursParToken({}), null);
});

test('un MoE : les tables en RAM, et les experts qui débordent aussi', async () => {
  const model = add('moe', 'radiance-native', MOE);
  const b = await besoins(model);
  assert.equal(b.enRam, 19500); assert.equal(b.experts, 30000);
  const r = await estimer(model, CARD);
  assert.equal(r.ok, true); assert.equal(r.context, 131072); assert.equal(r.needMiB, 23000); assert.ok(r.expertsEnRamMiB > 8000);
  assert.equal((await estimer(model, { ...CARD, placeMiB: 60000 })).expertsEnRamMiB, 0);
  assert.match((await estimer(model, { ...CARD, ramMiB: 22000 })).raison, /RAM/);
  assert.equal((await estimer(model, { ...CARD, placeMiB: 6000 })).ok, false, 'presque aucun expert sur la carte : trop lent');
});

test('un moteur qui ne sait pas mettre d’experts en RAM : tout sur la carte, ou rien ; son journal passe avant', async () => {
  const model = add('serre', 'paiton', MOE);
  assert.equal((await estimer(model, CARD)).ok, false);
  mkdirSync(DIRS.logs, { recursive: true });
  writeFileSync(path.join(DIRS.logs, 'engine-serre.log'), 'Actual usage is 14.00 GiB for consumed memory (weights + non-torch), 2.00 GiB for peak activation, and 1.0 GiB for CUDAGraph memory.');
  const r = await estimer(model, CARD);
  assert.equal(r.ok, true); assert.equal(r.source, 'relevé'); assert.ok(r.needMiB > 17 * 1024);
});

test('un modèle dense un peu trop gros : le contexte cède, puis c’est non', async () => {
  const model = add('dense', 'radiance-native', [['blk.0.a.weight', 20500], ['z.weight', 0]]);
  const r = await estimer(model, CARD);
  assert.equal(r.ok, true); assert.ok(r.context < 131072 && r.context >= 16384); assert.equal(r.expertsEnRamMiB, 0);
  const non = await estimer(model, { ...CARD, placeMiB: 20000 });
  assert.equal(non.ok, false); assert.ok(non.manqueMiB > 0);
});

test('sans l’option, un moteur exclusif est refusé comme avant ; fichiers illisibles : aussi, avec elle', async () => {
  setGpuSampler(async () => ({ usedMiB: 0, freeMiB: 32624, totalMiB: 32624 }));
  add('lui', 'paiton', MOE); add('autre', 'llama', [['a', 1], ['b', 0]]);
  const ask = { models: ['lui', 'autre'] };
  const before = await comboRequest('plan', ask).catch((e) => e);
  assert.equal(before.status, 409); assert.match(before.message, /se réserve toute la carte/);
  const after = await comboRequest('plan', { ...ask, estimation: true }).catch((e) => e);
  assert.equal(after.message, before.message, 'deux modèles de texte : pas d’estimation');
  assert.match((await comboRequest('start', { ...ask, estimation: true }).catch((e) => e)).message, /se réserve toute la carte/, 'deux modèles de texte : pas de lancement non plus');
});
