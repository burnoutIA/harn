import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holdGpu, releaseGpu } from '../src/gpu-queue.mjs';
import { componentsOf, MAIN_COMPONENTS, musicModelById, musicRequest } from '../src/music-models.mjs';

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
