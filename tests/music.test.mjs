import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holdGpu, releaseGpu } from '../src/gpu-queue.mjs';
import { componentsOf, inspectMusicRepo, MAIN_COMPONENTS, musicModelById, musicRequest } from '../src/music-models.mjs';

// La musique (ACE-Step 1.5) : ce qu'une demande dit, ce qu'un modèle demande sur le disque, et la
// carte rendue par le serveur de musique quand un autre la veut.

test('un morceau : description ou paroles exigées, bornes d’ACE-Step', () => {
  assert.throws(() => musicRequest({}), /caption/);
  const r = musicRequest({ caption: 'french house', bpm: 123, duration: 60, seed: 7 });
  assert.equal(r.task, 'text2music');
  assert.equal(r.bpm, 123);
  assert.equal(r.duration, 60);
  assert.equal(r.seed, 7);
  assert.equal(r.format, 'flac');
  assert.equal(r.thinking, true);
  assert.throws(() => musicRequest({ caption: 'x', bpm: 500 }), /bpm/);
  assert.throws(() => musicRequest({ caption: 'x', duration: 5 }), /duration/);
  assert.throws(() => musicRequest({ caption: 'x', format: 'aiff' }), /format/);
  assert.throws(() => musicRequest({ caption: 'x'.repeat(513) }), /512/);
});

test('instrumental : les paroles deviennent [Instrumental]', () => {
  assert.equal(musicRequest({ caption: 'electro', lyrics: 'la la', instrumental: true }).lyrics, '[Instrumental]');
});

test('une piste posée sur un morceau : audio source et instrument connus exigés', () => {
  assert.throws(() => musicRequest({ task: 'lego', track: 'bass', caption: 'slap' }), /src_audio/);
  assert.throws(() => musicRequest({ task: 'lego', track: 'kazoo' }, { src: '/tmp/a.flac' }), /track/);
  const r = musicRequest({ task: 'lego', track: 'bass', caption: 'slap bass' }, { src: '/tmp/a.flac' });
  assert.equal(r.track, 'bass');
  assert.equal(r.src_audio, '/tmp/a.flac');
  assert.throws(() => musicRequest({ task: 'complete', tracks: ['drums', 'banjo'] }, { src: '/tmp/a.flac' }), /tracks/);
  assert.throws(() => musicRequest({ task: 'remix' }), /task/);
});

test('chaque modèle demande le dépôt principal en plus de ses propres composants', () => {
  const xl = componentsOf(musicModelById('ace-step-1.5-xl'));
  for (const c of [...MAIN_COMPONENTS, 'acestep-v15-xl-turbo', 'acestep-v15-xl-base', 'acestep-5Hz-lm-4B']) assert.ok(xl.includes(c), c);
  const small = componentsOf(musicModelById('ace-step-1.5'));
  assert.deepEqual(small.filter((c) => !MAIN_COMPONENTS.includes(c)), ['acestep-v15-base']);
});

test('le serveur de musique rend la carte à qui la demande, pas à lui-même', async () => {
  const released = [];
  holdGpu('music', async () => { released.push('music'); });
  await releaseGpu('music');
  assert.deepEqual(released, []);
  await releaseGpu();
  assert.deepEqual(released, ['music']);
  holdGpu('music', null);
  await releaseGpu();
  assert.deepEqual(released, ['music']);
});

// Un faux Hugging Face : l'API du dépôt, puis son config.json.
function fakeHub(info, config) {
  return async (url) => ({
    ok: true, status: 200,
    json: async () => (url.includes('/api/models/') ? { sha: 'abc123', ...info } : config),
  });
}
const weights = (gb) => [{ rfilename: 'config.json', size: 1000 }, { rfilename: 'model.safetensors', size: gb * 1e9 }];

test('dépôt ajouté : un SFT XL prend la place du modèle des chansons', async () => {
  const { model, problem } = await inspectMusicRepo('ACE-Step/acestep-v15-xl-sft', fakeHub({ siblings: weights(20) },
    { architectures: ['AceStepConditionGenerationModel'], hidden_size: 2560, is_turbo: false, auto_map: { AutoModel: 'modeling_acestep_v15_xl_base.AceStepConditionGenerationModel' } }));
  assert.equal(problem, null);
  assert.equal(model.size, 'xl');
  assert.equal(model.role, 'turbo');
  assert.equal(model.turboComponent, 'hf--ACE-Step--acestep-v15-xl-sft');
  assert.equal(model.base, 'acestep-v15-xl-base');
  assert.equal(model.lm, 'acestep-5Hz-lm-4B');
  assert.deepEqual(model.sources[model.turboComponent], { repo: 'ACE-Step/acestep-v15-xl-sft', revision: 'abc123', module: 'modeling_acestep_v15_xl_base' });
});

test('dépôt ajouté : un modèle de base 2B prend la place du modèle des pistes', async () => {
  const { model } = await inspectMusicRepo('quelqu1/acestep-v15-base-electro', fakeHub({ siblings: weights(4.5) },
    { architectures: ['AceStepConditionGenerationModel'], hidden_size: 2048, is_turbo: false }));
  assert.equal(model.size, '2b');
  assert.equal(model.role, 'base');
  assert.equal(model.base, 'hf--quelqu1--acestep-v15-base-electro');
  assert.equal(model.turboComponent, 'acestep-v15-turbo');
});

test('dépôt ajouté : un LM 5Hz garde les modèles XL sur une grande carte, 2B sur une petite', async () => {
  const hub = fakeHub({ siblings: weights(8) }, { architectures: ['Qwen3ForCausalLM'] });
  const big = await inspectMusicRepo('quelqu1/acestep-5Hz-lm-4B-ft', hub, { vramMiB: 32 * 1024 });
  assert.equal(big.model.kind, 'lm');
  assert.equal(big.model.lm, 'hf--quelqu1--acestep-5Hz-lm-4B-ft');
  assert.equal(big.model.turboComponent, 'acestep-v15-xl-turbo');
  const small = await inspectMusicRepo('quelqu1/acestep-5Hz-lm-4B-ft', hub, { vramMiB: 12 * 1024 });
  assert.equal(small.model.turboComponent, 'acestep-v15-turbo');
});

test('dépôt ajouté : refusé s’il n’est pas ACE-Step, restreint ou sans safetensors', async () => {
  const other = await inspectMusicRepo('quelqu1/llama', fakeHub({ siblings: weights(8) }, { architectures: ['LlamaForCausalLM'] }));
  assert.equal(other.model, null);
  assert.match(other.problem, /ACE-Step/);
  const gated = await inspectMusicRepo('quelqu1/acestep-x', fakeHub({ gated: 'auto', siblings: weights(8) }, { architectures: ['AceStepConditionGenerationModel'] }));
  assert.match(gated.problem, /restreint/);
  const lora = await inspectMusicRepo('quelqu1/acestep-lora', fakeHub({ siblings: [{ rfilename: 'adapter.bin', size: 1e8 }] }, {}));
  assert.match(lora.problem, /safetensors/);
});
