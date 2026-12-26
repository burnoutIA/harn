import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { reapOrphans } from '../src/engine.mjs';

test('un Harn de test ne coupe pas le moteur en conteneur du vrai Harn', { skip: process.platform !== 'linux' }, async (t) => {
  // La même ligne de commande que vLLM dans son conteneur.
  const child = spawn('python3', ['-c', 'import time; print("ok", flush=True); time.sleep(20)', 'serve', '--served-model-name', 'qwen4-35b-a3b-paiton'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const started = await new Promise((resolve) => { child.on('error', () => resolve(false)); child.stdout.once('data', () => resolve(true)); });
  if (!started) return t.skip('pas de python3');
  try {
    await reapOrphans();
    assert.equal(child.signalCode, null);
    assert.equal(child.exitCode, null);
  } finally {
    child.kill('SIGKILL');
  }
});
