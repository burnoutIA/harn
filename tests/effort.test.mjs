import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, modelById } from '../src/catalog.mjs';
import { defaultEffort, effortChoices, effortOf } from '../src/effort.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { getState } from '../src/state.mjs';

const muse = modelById('muse-glimmer-1-5-30b-radiance');
const qwen = modelById('qwen3-8-27b-gguf-ud-q4-k-m');
const strata = modelById('swift15-flashnext-iq3s-strata');
const choose = (effort) => { getState().prefs = { effort }; };

test('le niveau demandé par le client est ignoré, où qu’il le mette', () => {
  choose({});
  for (const asked of ['none', 'low', 'high', 'xhigh', 'max']) {
    for (const body of [{ reasoning_effort: asked }, { reasoning: { effort: asked } }, { chat_template_kwargs: { reasoning_effort: asked } }]) {
      const shaped = shapeRequest({ messages: [], ...body }, qwen);
      assert.deepEqual(shaped.chat_template_kwargs, { reasoning_effort: 'medium' });
      assert.equal(shaped.reasoning_effort, undefined);
      assert.equal(shaped.reasoning, undefined);
    }
  }
});

test('le niveau choisi dans Harn s’applique au modèle, et à lui seul', () => {
  choose({ [muse.id]: 'low' });
  assert.equal(shapeRequest({ reasoning_effort: 'xhigh' }, muse).chat_template_kwargs.reasoning_effort, 'low');
  assert.equal(shapeRequest({ reasoning_effort: 'xhigh' }, qwen).chat_template_kwargs.reasoning_effort, 'medium');
  choose({ [muse.id]: 'off' });
  assert.deepEqual(shapeRequest({ reasoning_effort: 'xhigh' }, muse).chat_template_kwargs, { enable_thinking: false });
  // Un niveau que le modèle n'a pas (fiche changée depuis) : retour au niveau par défaut.
  choose({ [muse.id]: 'max' });
  assert.equal(effortOf(muse), 'high');
  choose({});
});

test('une application qui coupe la réflexion par le gabarit reste respectée', () => {
  choose({ [qwen.id]: 'xhigh' });
  assert.deepEqual(shapeRequest({ chat_template_kwargs: { enable_thinking: false } }, qwen).chat_template_kwargs, { enable_thinking: false });
  choose({});
});

test('Strata reçoit le niveau à la racine, « none » pour couper', () => {
  choose({});
  assert.equal(shapeRequest({ reasoning_effort: 'high' }, strata).reasoning_effort, 'medium');
  assert.equal(shapeRequest({}, strata, 'off').reasoning_effort, 'none');
  assert.equal(shapeRequest({ chat_template_kwargs: { enable_thinking: false } }, strata).reasoning_effort, 'none');
});

test('chaque fiche a un niveau par défaut que son gabarit connaît', () => {
  for (const model of MODELS.filter((m) => m.reasoning)) {
    assert.ok(effortChoices(model).includes(defaultEffort(model)) && defaultEffort(model) !== 'off', model.id);
    if (model.reasoningDefault) assert.ok(model.reasoningLevels.includes(model.reasoningDefault), model.id);
  }
  assert.deepEqual(effortChoices({ id: 'x', reasoning: false }), []);
});
