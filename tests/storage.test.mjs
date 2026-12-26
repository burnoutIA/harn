import './helpers/home.mjs';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DIRS } from '../src/paths.mjs';
import { addRoot, defaultRoot, listUnits, locate, moveUnit, onMissingDisk, placeUnit, removeRoot, removeUnit, setDefaultRoot } from '../src/storage.mjs';

// Les emplacements des modèles : un modèle sur un autre disque garde son chemin models/<id> (un lien),
// se déplace dans les deux sens sans rien perdre, et un disque absent ne le fait pas oublier.

mkdirSync(DIRS.models, { recursive: true });
const second = mkdtempSync(path.join(os.tmpdir(), 'harn-disque-'));
const isLink = (p) => lstatSync(p).isSymbolicLink();

test('un emplacement doit exister, et ne pas être le dossier principal', async () => {
  await assert.rejects(addRoot(path.join(second, 'absent')), /introuvable/);
  await assert.rejects(addRoot('relatif/models'), /chemin complet/);
  await assert.rejects(addRoot(DIRS.models), /principal/);
  const roots = await addRoot(second);
  assert.ok(roots.some((r) => r.dir === second && r.mounted && r.freeBytes > 0));
  assert.equal(defaultRoot(), DIRS.models);
});

test('installer sur l’autre disque : models/<id> devient un lien, les fichiers vont là-bas', async () => {
  assert.equal(await placeUnit('modele-a', second), second);
  const p = path.join(DIRS.models, 'modele-a');
  assert.ok(isLink(p));
  writeFileSync(path.join(p, 'poids.gguf'), 'abc'.repeat(1000));
  assert.ok(existsSync(path.join(second, 'modele-a', 'poids.gguf')));
  // Une unité déjà là reste où elle est, quel que soit le choix.
  assert.equal(await placeUnit('modele-a', null), second);
  // Sans choix : l'emplacement par défaut (le principal), un vrai dossier.
  assert.equal(await placeUnit('voice/voix-b', null), DIRS.models);
  assert.ok(!isLink(path.join(DIRS.models, 'voice', 'voix-b')));
});

test('déplacer dans les deux sens : même contenu, l’ancienne copie effacée', async () => {
  await moveUnit('modele-a', DIRS.models);
  const p = path.join(DIRS.models, 'modele-a');
  assert.ok(!isLink(p));
  assert.equal(readFileSync(path.join(p, 'poids.gguf'), 'utf8'), 'abc'.repeat(1000));
  assert.ok(!existsSync(path.join(second, 'modele-a')));
  await moveUnit('modele-a', second);
  assert.ok(isLink(p));
  assert.equal(readFileSync(path.join(p, 'poids.gguf'), 'utf8'), 'abc'.repeat(1000));
  assert.ok(!existsSync(`${p}.harn-old`));
  // Un modèle qui sert ne se déplace pas.
  await assert.rejects(moveUnit('modele-a', DIRS.models, { busy: () => 'Ce modèle est chargé' }), /chargé/);
});

test('on ne retire pas un emplacement qui a encore des modèles', async () => {
  await assert.rejects(removeRoot(second), /Déplacez-les/);
  setDefaultRoot(second);
  assert.equal(defaultRoot(), second);
  setDefaultRoot(null);
});

test('disque absent : le modèle est « sur un disque absent », pas oublié ni recréé ailleurs', async () => {
  const away = `${second}-demonte`;
  renameSync(second, away);
  try {
    const p = path.join(DIRS.models, 'modele-a');
    assert.equal(await onMissingDisk(p), true);
    assert.equal((await locate('modele-a')).missing, true);
    assert.ok((await listUnits()).find((u) => u.rel === 'modele-a').missing);
    await assert.rejects(placeUnit('modele-a', null), /disque absent/);
  } finally {
    renameSync(away, second);
  }
});

test('supprimer un modèle placé ailleurs efface ses fichiers là-bas, pas seulement le lien', async () => {
  const p = path.join(DIRS.models, 'modele-a');
  await removeUnit(p);
  assert.ok(!existsSync(p));
  assert.ok(!existsSync(path.join(second, 'modele-a')));
  assert.ok(existsSync(second));
  await assert.rejects(placeUnit('../evasion', second), /Unité inconnue/);
});
