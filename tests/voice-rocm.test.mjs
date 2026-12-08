import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelById } from '../src/catalog.mjs';
import { exclusive, needMiB } from '../src/placement.mjs';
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
