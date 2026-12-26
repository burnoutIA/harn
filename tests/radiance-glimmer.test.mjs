import './helpers/home.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { modelById } from '../src/catalog.mjs';
import { describe } from '../src/engine.mjs';
import { shapeRequest } from '../src/gateway.mjs';
import { RADIANCE_GLIMMER_ARMS, recipeFor, startingTuning } from '../src/loading.mjs';
import { DIRS } from '../src/paths.mjs';
import { exclusive } from '../src/placement.mjs';
import { assess } from '../src/planner.mjs';
import { RADIANCE_GLIMMER, RADIANCE_GLIMMER_ASSETS, RADIANCE_NATIVE, radianceRuntimeId } from '../src/runtimes.mjs';
import { sandboxAvailable } from '../src/sandbox.mjs';
import { update } from '../src/state.mjs';

const muse = modelById('muse-glimmer-1-5-30b-radiance');
const r9700 = { vramGiB: 31.8, ramGiB: 122, diskFreeGiB: 500, os: { platform: 'linux' }, primary: { vendor: 'amd', name: 'AMD Radeon AI PRO R9700', vramMiB: 32_560 } };

test('Muse Glimmer 1.5 : une R9700, 200k, seul sur la carte', () => {
  assert.equal(assess(muse, r9700).fit, 'full');
  assert.equal(assess(muse, r9700).context, 200000);
  assert.equal(assess(muse, { ...r9700, primary: { vendor: 'nvidia', name: 'NVIDIA GeForce RTX 3090' } }).fit, 'no');
  assert.ok(exclusive(muse, { seqs: 1 }));
});

test('une version de Radiance à part, figée, avec tous ses correctifs', () => {
  assert.equal(radianceRuntimeId(muse), 'radiance-glimmer');
  assert.notEqual(RADIANCE_GLIMMER.commit, RADIANCE_NATIVE.code);
  for (const ref of [RADIANCE_GLIMMER.commit, RADIANCE_GLIMMER.tree]) assert.match(ref, /^[0-9a-f]{40}$/);
  assert.ok(RADIANCE_GLIMMER.targets.includes('spechub'));
  assert.deepEqual(readdirSync(RADIANCE_GLIMMER_ASSETS).filter((n) => n.endsWith('.patch')).sort(), RADIANCE_GLIMMER.patches);
});

test('lancement : dans la bulle, le réglage mesuré, sans ceux de NemoChonk', async (t) => {
  if (!(await sandboxAvailable())) return t.skip('bubblewrap absent');
  const dir = path.join(DIRS.runtime, 'radiance-glimmer');
  update((s) => { s.runtimes['radiance-glimmer'] = { exe: `${dir}/src/bin/radiance`, home: `${dir}/src/home`, dir, rocm: '/rocm' }; });
  const tuning = startingTuning(muse, r9700);
  assert.equal(tuning, RADIANCE_GLIMMER_ARMS.dflash2);
  assert.equal(describe(tuning), tuning.radianceNativeArm);
  const recipe = recipeFor(muse, tuning);
  assert.equal(recipe.command, 'bwrap');
  assert.ok(recipe.args.includes('--unshare-all') && !recipe.args.includes('--share-net'));
  const script = recipe.args[recipe.args.indexOf('/bin/bash') + 1];
  assert.ok(existsSync(script), script);
  assert.ok(recipe.args.includes(path.dirname(script) + path.sep) || recipe.args.includes(path.dirname(script)), 'serve.sh et relay.py visibles dans la bulle');
  const writable = recipe.args.flatMap((a, i) => (a === '--bind' ? [recipe.args[i + 1]] : []));
  assert.deepEqual(writable, [path.dirname(recipe.socket)]);
  assert.ok(!recipe.args.includes(recipe.env.RADIANCE_API_KEY));
  assert.equal(recipe.env.RADIANCE_AQL_CHAIN, '0');
  assert.equal(recipe.seqs, 4);
  const yaml = readFileSync(recipe.args[recipe.args.indexOf('--config') + 1], 'utf8');
  for (const line of ['  gpu-headroom-mib: 1536', '    kv-cache-dtype: i8', '    max-model-len: 200000', '    max-num-seqs: 4', '    num-speculative-tokens: 15', '    draft-verify: block', '    temp: 1', '    top-k: 64']) assert.ok(yaml.includes(`${line}\n`), line);
  // Sans « kernels: libr4d » : le brouillon a besoin de spechub (refus au chargement, 2026-12-22).
  assert.doesNotMatch(yaml, /sidecar|expert|host-pool|kernels:/);
});

test('passerelle : chaque niveau du gabarit passe tel quel, réflexion coupée avec « none »', () => {
  const effort = (level) => shapeRequest({ messages: [] }, muse, level).chat_template_kwargs;
  for (const level of ['low', 'medium', 'high', 'xhigh']) assert.deepEqual(effort(level), { reasoning_effort: level });
  assert.deepEqual(effort(), { reasoning_effort: 'high' });
  assert.deepEqual(effort('off'), { enable_thinking: false });
});
