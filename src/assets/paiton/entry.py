# Le point d'entrée de l'image Paiton (container_entrypoint.py), lancé par serve.sh avec trois retouches :
# - sa vérification de carte exige que TOUS les nœuds /dev/dri soient des R9700 ; or ROCm 10 ne démarre
#   pas sans le nœud de la puce intégrée (HSA_STATUS_ERROR_OUT_OF_RESOURCES, mesuré le 2026-12-15) : on
#   passe tout /dev/dri, HIP_VISIBLE_DEVICES garde vLLM sur la R9700, et on vérifie seulement qu'il y en a une ;
# - vLLM sert aussi le modèle sous l'identifiant de Harn (le nom « qwen4 » de l'image reste, pour sa mise en route) ;
# - la clé de Harn (HARN_API_KEY) passe par --api-key, que la mise en route de l'image utilise aussi.
import os, subprocess, sys
from pathlib import Path

sys.path.insert(0, '/opt/paiton/release')
sys.argv[0] = '/opt/paiton/release/container_entrypoint.py'
import container_entrypoint as entry

R9700 = ('0x1002', '0x7551')


def has_r9700():
    for node in Path('/dev/dri').glob('renderD*'):
        dev = Path('/sys/class/drm') / node.name / 'device'
        try:
            if (dev / 'vendor').read_text().strip().lower() == R9700[0] and (dev / 'device').read_text().strip().lower() == R9700[1]:
                return True
        except OSError:
            pass
    return False


def check_gpu(*_args, **_kwargs):
    if not has_r9700():
        print('Aucune AMD Radeon AI PRO R9700 (PCI 1002:7551) visible : Paiton ne sert que cette carte.', file=sys.stderr, flush=True)
        raise SystemExit(entry.WRONG_GPU_EXIT)


entry.check_gpu = check_gpu

served = os.environ.get('HARN_SERVED')
popen = subprocess.Popen


def with_harn_name(command, *args, **kwargs):
    if served and isinstance(command, list) and '--served-model-name' in command:
        i = command.index('--served-model-name')
        command = command[:i + 1] + [served] + command[i + 1:]
    return popen(command, *args, **kwargs)


entry.subprocess.Popen = with_harn_name

key = os.environ.pop('HARN_API_KEY', '')
if key:
    sys.argv += ['--api-key', key]
sys.exit(entry.main())
