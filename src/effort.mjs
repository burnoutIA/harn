import { getState } from './state.mjs';

// Le niveau de réflexion se règle dans Harn, par modèle, et l'emporte sur celui du client : des harnais
// comme Copilot en imposent un sans le dire. Seule exception, une application qui coupe la réflexion par
// les options du gabarit (enable_thinking: false ; Gerty, Sophia), voir shapeRequest.

// Les façons dont un gabarit nomme « pas de réflexion » : une seule entrée, « off », dans l'interface.
const CUT = ['disabled', 'none', 'off'];
const FALLBACK = ['low', 'medium', 'xhigh'];

export function effortChoices(model) {
  if (!model?.reasoning) return [];
  const levels = model.reasoningLevels?.length ? model.reasoningLevels : FALLBACK;
  return ['off', ...levels.filter((level) => !CUT.includes(level))];
}

// Sans choix de l'utilisateur : le niveau préconisé de la fiche, sinon medium (le défaut des gabarits,
// souvent xhigh, épuise la réponse en réflexion sur les longues sessions), sinon high (Qwen4, NemoChonk).
export function defaultEffort(model) {
  const choices = effortChoices(model);
  return [model?.reasoningDefault, 'medium', 'high'].find((level) => choices.includes(level)) ?? choices.at(-1) ?? null;
}

export function effortOf(model) {
  const chosen = getState().prefs?.effort?.[model?.id];
  return effortChoices(model).includes(chosen) ? chosen : defaultEffort(model);
}
