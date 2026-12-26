#!/usr/bin/env bash
# Paiton (ElioVP : vLLM 0.29 + ROCm 10, greffon et noyaux HIP pour la R9700) lancé par Harn
# (loading.mjs, recipeFor). Podman au premier plan : Harn suit ce processus, et l'arrêter arrête le
# conteneur. Les poids, leur relevé d'empreintes et les caches de compilation vivent dans CACHE_DIR
# (models/<id>, éventuellement un lien vers un autre disque).
# Mesuré le 2026-12-15 sur une R9700 (4 bits, réflexion active) : ~380 tok/s en code, ~190 en prose,
# prompt de 19k lu à ~14 300 tok/s ; IQ de Harn 123.
# Variables : IMAGE PORT SERVED CACHE_DIR VLLM_API_KEY [WEIGHTS CTX VISION HIP_DEVICE]
set -uo pipefail
: "${IMAGE:?}" "${PORT:?}" "${SERVED:?}" "${CACHE_DIR:?}"
NAME=harn-paiton
ASSETS="$(cd "$(dirname "$0")" && pwd)"

# Un conteneur resté d'un arrêt brutal tiendrait encore la carte.
podman rm -f "$NAME" >/dev/null 2>&1 || true

stop() {
  podman stop -t 15 "$NAME" >/dev/null 2>&1
  podman rm -f "$NAME" >/dev/null 2>&1
  exit 0
}
trap stop TERM INT HUP

# La clé passe par l'environnement (-e sans valeur), pas par la ligne de commande visible de tous.
export HARN_API_KEY="${VLLM_API_KEY:-}"

EXTRA=()
[ -n "${CTX:-}" ] && EXTRA+=(--max-model-len "$CTX")
[ "${VISION:-0}" = 1 ] && EXTRA+=(--vision)

# Tout /dev/dri : ROCm 10 ne démarre pas sans le nœud de la puce intégrée (entry.py).
podman run --rm --name "$NAME" \
  --device /dev/kfd --device /dev/dri --group-add keep-groups \
  --security-opt label=disable --ipc host \
  -p "127.0.0.1:${PORT}:8000" \
  -v "$ASSETS/entry.py:/opt/harn/entry.py:ro" \
  -v "$CACHE_DIR:/models/cache" \
  -e HIP_VISIBLE_DEVICES="${HIP_DEVICE:-0}" \
  -e HARN_SERVED="$SERVED" -e HARN_API_KEY \
  --entrypoint python3 "$IMAGE" /opt/harn/entry.py \
  --offline --weights "${WEIGHTS:-4bit}" --thinking on "${EXTRA[@]}" &
wait $!
