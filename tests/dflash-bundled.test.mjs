import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEntry } from '../src/custom-models.mjs';
import { dflashEligible, dflashMiB } from '../src/levers.mjs';

const REPO = 'meta-models/Muse-Glimmer-1.5-30B-GGUF';
const draft = { name: 'dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf', bytes: 1883980192, sha256: 'f6', bundled: true };
const quant = { quant: 'Q4_K', bytes: 15686273440, files: [{ name: 'Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf', bytes: 15686273440 }] };
const profile = { arch: 'muse-glimmer', contextLength: 1048576, experts: 0, kvBytesPerToken: { f16: 13312, q8_0: 7072, q4_0: 3744 } };

test('le brouillon DFlash livré entre dans la fiche, avec son dépôt', () => {
  const entry = buildEntry({ repo: REPO, quant, profile, dflash: draft });
  assert.deepEqual(entry.dflash, { repo: REPO, ...draft });
  assert.equal(buildEntry({ repo: REPO, quant, profile }).dflash, undefined);
});

test('sa taille réelle est réservée ; celui de Qwen3.8 garde ses 1 200 Mio', () => {
  assert.equal(dflashMiB({ dflash: { bytes: 1_143_006_816 } }), 1201);
  assert.ok(dflashMiB({ dflash: draft }) > 1796);
});

test('RDNA 4 : seulement un brouillon livré avec le modèle', () => {
  assert.equal(dflashEligible({ dflash: draft }, { arch: 'rdna4' }, 8000), true);
  assert.equal(dflashEligible({ dflash: draft }, { arch: 'rdna4' }, 3000), false);
  assert.equal(dflashEligible({ dflash: { bytes: 1_140_000_000 } }, { arch: 'rdna4' }, 8000), false);
  assert.equal(dflashEligible({ dflash: { bytes: 1_140_000_000 } }, { arch: 'ampere' }, 8000), true);
  assert.equal(dflashEligible({}, { arch: 'rdna4' }, 8000), false);
});
