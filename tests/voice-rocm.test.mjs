import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { modelById } from '../src/catalog.mjs';
import { RADIANCE_QWEN4_ARMS, recipeFor } from '../src/loading.mjs';
import { DIRS } from '../src/paths.mjs';
import { exclusive, needMiB } from '../src/placement.mjs';
import { update } from '../src/state.mjs';
import { describeVoiceModel, VOICE_MODELS } from '../src/voice-models.mjs';

// La voix sur une Radeon (image radiance-omni) et Inkling sous Radiance natif réduit à une conversation :
// le combo de la R9700 (Sophia, 2026-12-08).

const qwen = VOICE_MODELS.find((m) => m.id === 'qwen3-tts-1.7b-base');
const voxtral = VOICE_MODELS.find((m) => m.id === 'voxtral');

test('Radeon : Qwen3-TTS a sa place mesurée, sans la forme fp8 (non essayée sous ROCm)', () => {
  const cuda = describeVoiceModel(qwen);
  const rocm = describeVoiceModel(qwen, { rocm: true });
  assert.equal(cuda.needMiB, 7200);
  assert.ok(cuda.compact);
  assert.equal(rocm.needMiB, 8000);
  assert.equal(rocm.compact, null);
  // Voxtral n'est pas validé sur une Radeon : pas de place connue, le combo le refuse.
  assert.equal(describeVoiceModel(voxtral, { rocm: true }).needMiB, null);
});

test('Radeon : la configuration de Sophia (rampe, deux requêtes) par-dessus celle de l’image', () => {
  const { family } = describeVoiceModel(qwen, { rocm: true });
  const yaml = family.deploy({ share: ['0.160', '0.080'], deployDir: '/d', rocm: true });
  assert.match(yaml, /^base_config: \/d\/qwen3_tts\.yaml$/m);
  assert.match(yaml, /codec_chunk_ramp: \[2, 3, 5, 8, 12, 18, 25\]/);
  assert.equal((yaml.match(/max_num_seqs: 2/g) ?? []).length, 2);
  assert.match(yaml, /gpu_memory_utilization: 0\.160/);
  // Sous Cuda, rien ne change : une requête, pas de rampe.
  const cuda = family.deploy({ share: ['0.2', '0.06'], deployDir: '/d' });
  assert.doesNotMatch(cuda, /codec_chunk_ramp|connectors/);
  assert.equal((cuda.match(/max_num_seqs: 1/g) ?? []).length, 2);
});

test('Radiance natif : exclusif avec ses quatre conversations, partageable avec une seule', () => {
  const inkling = modelById('inkling-2-mini-radiance');
  const tuning = { context: 153600, drafting: 'dflash2' };
  assert.equal(exclusive(inkling, tuning), true);
  assert.equal(exclusive(inkling, { ...tuning, seqs: 1 }), false);
  // Les poids (14,4 Gio) et une conversation de 150k en int8 (~2,6 Gio), tampons et 5 % compris :
  // ~18,9 Gio, au-dessus des 17,06 mesurés.
  const need = needMiB(inkling, { ...tuning, seqs: 1 });
  assert.ok(need > 17_470 && need < 20_000, String(need));
});

test('Qwen4 sous Radiance : la table n-gram reste en RAM, la place d’une voix est là', () => {
  const qwen4 = modelById('qwen4-35b-a3b-radiance');
  const alone = { context: 176128, seqs: 1 };
  assert.ok(!exclusive(qwen4, alone) && exclusive(qwen4, { context: 200000 }));
  // 18,5 Gio de poids sur la carte et non les 40 du fichier ; le cache d'une seule conversation.
  const need = needMiB(qwen4, alone);
  assert.ok(need > 21_000 && need < 23_500, String(need));
  // R9700 : 32 624 Mio, 1 536 de marge, une voix de 8 000.
  assert.ok(need + 8000 + 1536 < 32_624);
});

test('Qwen4 dans un combo : deux conversations, 22,3 Gio avec la voix, des experts en RAM, mesuré sur ce qui est libre', () => {
  const qwen4 = modelById('qwen4-35b-a3b-radiance');
  const tuning = { ...RADIANCE_QWEN4_ARMS.copies, ...qwen4.combo };
  assert.equal(needMiB(qwen4, tuning), 14_800);
  assert.ok(!exclusive(qwen4, tuning));
  assert.ok(needMiB(qwen4, tuning) + describeVoiceModel(qwen, { rocm: true }).needMiB <= 23 * 1024);
  update((s) => { s.runtimes['radiance-native'] = { exe: '/r/bin/radiance', home: '/r/home', dir: path.join(DIRS.runtime, 'radiance-native') }; });
  const yaml = (extra) => readFileSync(recipeFor(qwen4, { ...tuning, ...extra }).args[1], 'utf8');
  // La voix a déjà pris ses 8 000 Mio : Radiance laisse libre tout ce qui dépasse sa part.
  const beside = yaml({ freeMiB: 24_500 });
  for (const line of ['gpu-headroom-mib: 9700', 'placement: expert_tiered', 'host-pool-mib: 14000', 'max-num-seqs: 2', 'max-model-len: 131072']) assert.ok(beside.includes(line), line);
  // Seul, rien ne change : toute la carte, quatre conversations.
  const alone = readFileSync(recipeFor(qwen4, RADIANCE_QWEN4_ARMS.copies).args[1], 'utf8');
  assert.ok(alone.includes('gpu-headroom-mib: 1536') && alone.includes('max-num-seqs: 4') && !alone.includes('expert_tiered'));
});
