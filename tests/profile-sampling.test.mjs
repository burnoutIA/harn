import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shapeRequest } from '../src/gateway.mjs';
import { MODELS } from '../src/catalog.mjs';

const qwen = MODELS.find((model) => model.id === 'qwen3-8-27b-gguf-ud-q4-k-m');

test('le profil remplace l’échantillonnage du client, quel qu’il soit', () => {
  const shaped = shapeRequest({ messages: [], temperature: 0, top_p: 1, frequency_penalty: 0.5 }, qwen);
  assert.equal(shaped.temperature, 1);
  assert.equal(shaped.top_p, 0.95);
  assert.equal(shaped.top_k, 20);
  assert.equal(shaped.presence_penalty, 1.5);
  assert.equal(shaped.frequency_penalty, undefined);
});

test('un moteur vLLM ne reçoit que les champs OpenAI', () => {
  const shaped = shapeRequest({ messages: [] }, { ...qwen, engine: 'radiance' });
  assert.equal(shaped.temperature, 1);
  assert.equal(shaped.top_k, undefined);
  assert.equal(shaped.repeat_penalty, undefined);
});

test('un modèle sans réflexion garde l’échantillonnage du client', () => {
  const shaped = shapeRequest({ messages: [], temperature: 0.2 }, { ...qwen, reasoning: false });
  assert.equal(shaped.temperature, 0.2);
});
