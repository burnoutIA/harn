import { displayName, modelById } from './catalog.mjs';
import { comboOf } from './combo-state.mjs';
import { getState } from './state.mjs';
import { describeVoiceModel } from './voice-models.mjs';
import { containerHere, voiceHere, voiceInstalledHere, voiceModelById } from './voice.mjs';

// Les combos qu'on appelle par leur nom : « texte+voix » (les identifiants de leurs deux modèles,
// joints par +). Ils apparaissent dans /v1/models et dans pi comme un modèle ; une requête qui en
// nomme un lance le combo s'il ne tient pas déjà la carte (combo.mjs, ensureCombo), puis elle est
// servie par son modèle de texte, ou par sa voix pour les routes audio. Rien n'est gardé chargé :
// le combo part après son temps d'inactivité, comme un modèle seul.
//
// Ceux qui sont listés : les combos mesurés ci-dessous, sur la carte où ils l'ont été, et ceux que
// cette machine a déjà lancés avec succès (state.comboSaved, avec ce qu'ils y ont réellement pris).
// Les deux modèles doivent être installés ici.

export const SEPARATOR = '+';
export const comboName = (ids) => ids.join(SEPARATOR);

// gpu : le nom de la carte où le combo a été mesuré.
export const COMBO_PRESETS = [
  {
    models: ['inkling-2-mini-radiance', 'qwen3-tts-1.7b-base'],
    gpu: /R9700/i,
    minContext: 32768,
    // Mesuré le 2026-12-08 pour Sophia (appel vocal local), voix en image radiance-omni.
    note: 'Inkling en une conversation de 148k (17,3 Gio) + la voix (~7,6 Go). Inkling 228 tok/s seul, ~170 pendant que la voix parle ; voix en flux, premiers octets ~190 ms, 1,9 à 2,4 fois le temps réel. Prêt en ~2 min.',
  },
  {
    models: ['swift15-q27-iq3s-mtp', 'qwen3-tts-1.7b-base'],
    gpu: /RTX 3090/i,
    minContext: 32768,
    // Le combo de Sophia sur le PC 2 depuis le 2026-11-22 (voix compacte fp8).
    note: 'Le 27B Swift IQ3_S (KV q8_0, MTP) à côté de la voix compacte (fp8, ~5,3 Go). ~100 tok/s ; la voix 7 fois le temps réel seule, 1,6 pendant la lecture d’un long prompt.',
  },
];

// Un membre installé ici : modèle de texte ou de voix (une voix qui tourne sur cette carte).
function memberHere(id) {
  const state = getState();
  const text = modelById(id);
  if (text && state.models[id]?.installedAt) return { id, kind: 'text', model: text, name: displayName(text) };
  const voice = voiceModelById(id);
  if (voice && voiceHere() && voiceInstalledHere(id) && describeVoiceModel(voice, { rocm: containerHere() }).needMiB) return { id, kind: 'voice', model: voice, name: voice.name };
  return null;
}

// Le combo que nomme name (« a+b »), si ses deux modèles sont ici : { name, ids, members }, sinon null.
// Un nom « …@machine » n'est jamais un combo d'ici (la passerelle le relaie).
export function resolveCombo(name) {
  const text = String(name ?? '');
  if (!text.includes(SEPARATOR) || text.includes('@')) return null;
  const ids = text.split(SEPARATOR);
  if (ids.length !== 2 || ids[0] === ids[1]) return null;
  const members = ids.map(memberHere);
  if (members.some((m) => !m)) return null;
  if (members.filter((m) => m.kind === 'voice').length > 1) return null;
  return { name: comboName(ids), ids, members };
}

// La liste : les combos mesurés pour cette carte, puis ceux lancés ici, sans doublon.
export function comboPresets() {
  const state = getState();
  const gpu = state.hardware?.primary?.name ?? '';
  const saved = state.comboSaved ?? {};
  const running = comboOf();
  const out = new Map();
  const add = (ids, extra) => {
    const resolved = resolveCombo(comboName(ids));
    if (!resolved || out.has(resolved.name)) return;
    const record = saved[resolved.name] ?? null;
    const text = resolved.members.find((m) => m.kind === 'text');
    const same = running && running.models.length === ids.length && running.models.every((m) => ids.includes(m.id));
    out.set(resolved.name, {
      id: resolved.name,
      name: resolved.members.map((m) => m.name).join(' + '),
      models: resolved.members.map(({ id, kind, name }) => ({ id, kind, name })),
      minContext: extra.minContext ?? record?.minContext ?? null,
      note: extra.note ?? null,
      measured: extra.measured ?? false,
      // Ce que le dernier lancement ici a donné.
      last: record ? { at: record.at, context: record.context ?? null, usedMiB: record.usedMiB ?? null, seconds: record.seconds ?? null } : null,
      context: record?.context ?? (text ? state.profiles[text.id]?.tuning?.context ?? null : null),
      vision: Boolean(text?.model.vision),
      reasoning: Boolean(text?.model.reasoning),
      status: same ? running.status : null,
    });
  };
  for (const preset of COMBO_PRESETS) if (preset.gpu.test(gpu)) add(preset.models, { ...preset, measured: true });
  for (const record of Object.values(saved)) add(record.models, {});
  return [...out.values()];
}
