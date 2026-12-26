import { modelById } from './catalog.mjs';
import { comboText } from './combo-state.mjs';
import { setModelQuality } from './custom-models.mjs';
import { activationBlocker, releaseGpu, withGpu } from './gpu-queue.mjs';
import { qualifies } from './iq-final.mjs';
import { IQ_VERSION, runIqTest, withFinal } from './iq-test.mjs';
import { startingTuning } from './loading.mjs';
import { placeAndLoad } from './placement.mjs';
import { writeMachineFacts } from './machine-doc.mjs';
import { configurePi } from './pi.mjs';
import { makePlan } from './planner.mjs';
import { iqScores } from './scores.mjs';
import { getState, update } from './state.mjs';

// Charger un modèle installé, et lui faire passer le banc d'intelligence.
// Activer un modèle installé avec ses réglages gagnants (ou ceux par défaut s'il n'a pas de banc).
const activations = new Map();
// Les chargements en cours (celui du démarrage surtout) : le banc les laisse finir avant d'arrêter
// les autres moteurs, sinon le modèle mesuré se charge pendant que la carte se remplit encore.
export const activationsSettled = () => Promise.allSettled([...activations.values()]);
export function activate(modelId) {
  const blocked = activationBlocker(modelId);
  if (blocked) return Promise.reject(new Error(blocked));
  if (!activations.has(modelId)) {
    activations.set(modelId, (async () => {
      const model = modelById(modelId);
      const state = getState();
      const saved = state.profiles[modelId]?.tuning;
      // Un réglage d'une version précédente (sans backend) est refait à partir des a priori.
      // HyperQwen n'a pas de backend : son réglage gagnant (MTP ou DFlash2) est repris tel quel.
      const benched = saved?.backend || model.engine === 'strata' || (['hyperqwen', 'radiance', 'ink2', 'lfm3', 'strata-inkling', 'radiance-native', 'paiton'].includes(model.engine) && saved) ? saved : startingTuning(model, state.hardware);
      // Dans un combo (combo.mjs) : le réglage du banc au contexte du plan, une seule session.
      const tuning = comboText(modelId)?.tuning ?? benched;
      // Le serveur de musique garde la carte entre deux morceaux : il la rend au modèle de texte.
      await releaseGpu();
      // À côté des modèles déjà chargés s'il tient, sinon à la place des inactifs (placement.mjs).
      const loaded = await placeAndLoad(model, tuning ?? {});
      // Une réduction faite au chargement reste ponctuelle : seul le banc fixe les réglages.
      if (getState().pi.installed) await configurePi().catch(() => {});
      return loaded.active;
    })().finally(() => activations.delete(modelId)));
  }
  return activations.get(modelId);
}
// L'IA locale analyse ses propres mesures et l'écrit dans le carnet de la machine.
// Le petit test d'intelligence : sur le modèle demandé (chargé si besoin).
const iqRuns = new Map();
// final : seulement la finale, pour un modèle déjà testé qui s'y qualifie.
export function runIq(modelId, { final = false } = {}) {
  if (!iqRuns.has(modelId)) {
    iqRuns.set(modelId, withGpu(modelId, async () => {
      update((s) => { (s.profiles[modelId] ??= {}).iqRunning = 'Préparation'; });
      try {
        if (getState().engines?.[modelId]?.status !== 'ready') await activate(modelId);
        // Le contexte réellement chargé (argument -c du moteur, partagé entre ses sessions) borne
        // la taille du journal du banc.
        const engine = getState().engines?.[modelId] ?? {};
        const engineArgs = engine.args ?? [];
        const loaded = engineArgs.includes('-c') ? Math.floor(Number(engineArgs[engineArgs.indexOf('-c') + 1]) / (engine.slots ?? 1)) : null;
        const context = loaded || getState().profiles[modelId]?.tuning?.context || 32768;
        const onProgress = (detail) => update((s) => { s.profiles[modelId].iqRunning = detail; });
        const known = getState().profiles[modelId]?.iq;
        const result = final && known?.version === IQ_VERSION && qualifies(known.categories)
          ? await withFinal(modelId, known, onProgress)
          : await runIqTest(modelId, { context, onProgress });
        update((s) => { s.profiles[modelId].iq = result; s.profiles[modelId].iqRunning = null; s.profiles[modelId].iqError = null; });
        await setModelQuality(modelId, result.score);
        // Le classement des modèles dépend du score : le plan est recalculé.
        update((s) => { s.plan = makePlan(s.hardware, iqScores(s), s.profiles); });
        await writeMachineFacts().catch(() => {});
        return result;
      } catch (error) {
        update((s) => { s.profiles[modelId].iqRunning = null; s.profiles[modelId].iqError = error.message; });
        throw error;
      }
    }).finally(() => iqRuns.delete(modelId)));
  }
  return iqRuns.get(modelId);
}
