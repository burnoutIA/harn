#!/usr/bin/env bash
# La voix de Harn sur une Radeon RDNA4 : vLLM-Omni dans l'image radiance-omni (Containerfile), lancé
# par Harn (voice.mjs, launch). Podman au premier plan : Harn suit ce processus, et l'arrêter arrête
# le conteneur.
# Les caches de compilation (vLLM, Triton, Inductor, les noyaux aiter construits au premier
# démarrage) vivent dans CACHE_DIR : sans eux, chaque démarrage recompile pendant ~2 min.
# Variables : IMAGE PORT MODEL_DIR CONFIG SERVED CACHE_DIR [HIP_DEVICE]
set -uo pipefail
: "${IMAGE:?}" "${PORT:?}" "${MODEL_DIR:?}" "${CONFIG:?}" "${SERVED:?}" "${CACHE_DIR:?}"
NAME=harn-voice

# Un conteneur resté d'un arrêt brutal tiendrait encore la carte.
podman rm -f "$NAME" >/dev/null 2>&1 || true
mkdir -p "$CACHE_DIR"

stop() {
  podman stop -t 10 "$NAME" >/dev/null 2>&1
  podman rm -f "$NAME" >/dev/null 2>&1
  exit 0
}
trap stop TERM INT HUP

podman run --rm --name "$NAME" \
  --device /dev/kfd --device /dev/dri --group-add keep-groups \
  --security-opt label=disable --ipc host \
  -p "127.0.0.1:${PORT}:8091" \
  -v "$MODEL_DIR:/model:ro" \
  -v "$CONFIG:/harn/deploy.yaml:ro" \
  -v "$CACHE_DIR:/cache" \
  -e HIP_VISIBLE_DEVICES="${HIP_DEVICE:-0}" \
  -e HF_HUB_OFFLINE=1 \
  -e VLLM_CACHE_ROOT=/cache/vllm -e TRITON_CACHE_DIR=/cache/triton \
  -e TORCHINDUCTOR_CACHE_DIR=/cache/inductor -e AITER_JIT_DIR=/cache/aiter-jit \
  --entrypoint vllm-omni "$IMAGE" \
  serve /model --omni --deploy-config /harn/deploy.yaml --trust-remote-code \
  --served-model-name "$SERVED" --host 0.0.0.0 --port 8091 &
wait $!
