"""Le serveur de musique de Harn (src/music.mjs) : ACE-Step 1.5 chargé une fois, une génération à la fois.

Lancé par Harn dans le venv de runtime/ace-step, avec le dépôt d'ACE-Step dans PYTHONPATH et
ACESTEP_CHECKPOINTS_DIR sur models/music/checkpoints. Deux modèles de diffusion (DiT) se relaient :
turbo pour les chansons (8 étapes), base pour les pistes d'un instrument (lego, extract, complete),
que seul le modèle de base sait faire. Un seul est sur la carte à la fois.

    python serve.py serve --port 4759 --turbo acestep-v15-xl-turbo --base acestep-v15-xl-base --lm acestep-5Hz-lm-4B
    python serve.py download --components vae,acestep-v15-xl-turbo,...

GET /health : prêt. POST /generate : JSON (voir generate), écrit le fichier demandé (out), renvoie
les métadonnées choisies par le modèle de langue.
"""

import argparse
import gc
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TASKS = {"text2music", "cover", "repaint", "lego", "extract", "complete"}
BASE_TASKS = {"lego", "extract", "complete"}


def pick_device():
    """La carte la plus puissante, seule visible : la puce graphique du processeur (ROCm) ou une
    petite carte d'affichage ne doit pas être prise pour cuda:0. Comptée en unités de calcul, pas
    en mémoire : la puce du processeur annonce la RAM partagée (61 Go contre 32 pour une R9700).
    Fait avant d'importer torch ici."""
    if os.environ.get("HARN_DEVICE_PICKED"):
        return
    probe = "import torch,json;print(json.dumps([torch.cuda.get_device_properties(i).multi_processor_count for i in range(torch.cuda.device_count())]))"
    try:
        sizes = json.loads(subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, timeout=120).stdout.strip().splitlines()[-1])
    except Exception:
        sizes = []
    env = {**os.environ, "HARN_DEVICE_PICKED": "1"}
    if len(sizes) > 1:
        best = str(max(range(len(sizes)), key=lambda i: sizes[i]))
        rocm = bool(os.environ.get("HARN_ROCM"))
        env["HIP_VISIBLE_DEVICES" if rocm else "CUDA_VISIBLE_DEVICES"] = best
    os.execve(sys.executable, [sys.executable, *sys.argv], env)


def download(components, sources):
    """Les poids : le dépôt principal (VAE, encodeur de texte, turbo 2B, LM 1.7B), toujours exigé
    par ACE-Step, puis les sous-modèles demandés. sources : les composants venus d'un dépôt Hugging
    Face ajouté ({nom: {repo, revision, module}}), téléchargés à leur révision ; leur code
    (module) recopié depuis acestep/models/ quand le dépôt n'a que des poids."""
    from acestep.model_downloader import (MAIN_MODEL_COMPONENTS, check_main_model_exists, check_model_exists,
                                          download_main_model, download_submodel, get_checkpoints_dir)
    root = get_checkpoints_dir()
    root.mkdir(parents=True, exist_ok=True)
    if not check_main_model_exists(root):
        print("Dépôt principal ACE-Step/Ace-Step1.5", flush=True)
        ok, msg = download_main_model(root)
        if not ok:
            raise SystemExit(msg)
    for name, source in sources.items():
        if check_model_exists(name, root):
            continue
        from huggingface_hub import snapshot_download
        print(f"Dépôt {source['repo']}", flush=True)
        snapshot_download(repo_id=source["repo"], revision=source.get("revision"), local_dir=str(root / name))
        module = source.get("module")
        if module and not (root / name / f"{module}.py").exists():
            import glob
            import shutil
            here = os.path.dirname(os.path.abspath(__import__("acestep").__file__))
            found = sorted(glob.glob(os.path.join(here, "models", "*", f"{module}.py")))
            if not found:
                raise SystemExit(f"Code {module} introuvable dans ACE-Step : ce dépôt vise une autre version")
            for py in glob.glob(os.path.join(os.path.dirname(found[0]), "*.py")):
                if not py.endswith("__init__.py"):
                    shutil.copy(py, root / name / os.path.basename(py))
        if not check_model_exists(name, root):
            raise SystemExit(f"{source['repo']} : pas de poids reconnus après téléchargement")
    for name in components:
        if name in sources or name in MAIN_MODEL_COMPONENTS or check_model_exists(name, root):
            continue
        print(f"Sous-modèle {name}", flush=True)
        ok, msg = download_submodel(name, root)
        if not ok:
            raise SystemExit(msg)
    print("Poids complets", flush=True)


class Engine:
    def __init__(self, args):
        import torch
        from acestep.handler import AceStepHandler
        from acestep.llm_inference import LLMHandler

        self.torch = torch
        self.args = args
        self.rocm = bool(getattr(torch.version, "hip", None))
        self.dit = AceStepHandler()
        self.dit_name = None
        self.lock = threading.Lock()
        self.load_dit(args.turbo)
        self.llm = LLMHandler()
        status, ok = self.llm.initialize(checkpoint_dir=os.environ["ACESTEP_CHECKPOINTS_DIR"], lm_model_path=args.lm,
                                         backend="pt", device="cuda", dtype=torch.bfloat16)
        if not ok:
            raise RuntimeError(status)

    def load_dit(self, name):
        if self.dit_name == name:
            return
        self.dit_name = None
        gc.collect()
        self.torch.cuda.empty_cache()
        status, ok = self.dit.initialize_service(project_root=self.args.repo, config_path=name, device="cuda")
        if not ok:
            raise RuntimeError(status)
        self.dit_name = name

    def generate(self, req):
        from acestep.constants import TASK_INSTRUCTIONS
        from acestep.inference import GenerationConfig, GenerationParams, generate_music

        task = req.get("task") or "text2music"
        if task not in TASKS:
            raise ValueError(f"tâche inconnue : {task}")
        base = task in BASE_TASKS
        name = self.args.base if base else self.args.turbo
        if not name:
            raise ValueError(f"la tâche {task} demande le modèle de base, absent de ce modèle de musique")
        with self.lock:
            self.load_dit(name)
            fields = dict(
                task_type=task,
                caption=str(req.get("caption") or ""),
                lyrics=str(req.get("lyrics") or ""),
                instrumental=bool(req.get("instrumental")),
                vocal_language=req.get("language") or "unknown",
                keyscale=req.get("key") or "",
                timesignature=str(req.get("time_signature") or ""),
                seed=int(req["seed"]) if req.get("seed") is not None else -1,
                thinking=bool(req.get("thinking", True)),
            )
            if req.get("bpm"):
                fields["bpm"] = int(req["bpm"])
            if req.get("duration"):
                fields["duration"] = float(req["duration"])
            if req.get("src_audio"):
                fields["src_audio"] = req["src_audio"]
            if req.get("reference_audio"):
                fields["reference_audio"] = req["reference_audio"]
            if task in ("repaint", "lego"):
                fields["repainting_start"] = float(req.get("repaint_start") or 0.0)
                fields["repainting_end"] = float(req["repaint_end"]) if req.get("repaint_end") is not None else -1.0
                if task == "repaint":
                    fields["chunk_mask_mode"] = "explicit"
            if task == "cover" and req.get("cover_strength") is not None:
                fields["audio_cover_strength"] = float(req["cover_strength"])
            track = req.get("track")
            if task in ("lego", "extract"):
                fields["instruction"] = TASK_INSTRUCTIONS[task].format(TRACK_NAME=track.upper()) if track else TASK_INSTRUCTIONS[f"{task}_default"]
            if task == "complete":
                tracks = [t.upper() for t in req.get("tracks") or []]
                fields["instruction"] = TASK_INSTRUCTIONS["complete"].format(TRACK_CLASSES=" | ".join(tracks)) if tracks else TASK_INSTRUCTIONS["complete_default"]
            # Les étapes selon le modèle chargé : 8 pour un turbo (guidage intégré), 50 sinon (base,
            # SFT ou réglage fin non distillé), avec guidage.
            if self.dit.is_turbo_model():
                fields.update(inference_steps=int(req.get("steps") or 8), shift=3.0)
            else:
                fields.update(inference_steps=int(req.get("steps") or 50), guidance_scale=7.0, shift=1.0)
            params = GenerationParams(**fields)
            fmt = req.get("format") or "flac"
            config = GenerationConfig(batch_size=1, audio_format=fmt, use_random_seed=fields["seed"] < 0,
                                      seeds=None if fields["seed"] < 0 else [fields["seed"]])
            out_dir = req["out_dir"]
            started = time.time()
            self.torch.cuda.reset_peak_memory_stats()
            result = generate_music(self.dit, self.llm, params, config, save_dir=out_dir)
            if not result.success or not result.audios:
                raise RuntimeError(result.error or result.status_message or "génération sans audio")
            audio = result.audios[0]
            seed = (audio.get("params") or {}).get("seed")
            # -1 : la durée du morceau de départ (lego, extract…), pas une durée choisie.
            duration = params.cot_duration or params.duration
            duration = duration if duration and duration > 0 else None
            return {
                "file": audio["path"],
                "seconds": round(time.time() - started, 1),
                "peak_mib": round(self.torch.cuda.max_memory_allocated() / 2**20),
                "seed": seed,
                "dit": self.dit_name,
                "metas": {
                    "bpm": params.cot_bpm or params.bpm,
                    "key": params.cot_keyscale or params.keyscale or None,
                    "time_signature": params.cot_timesignature or params.timesignature or None,
                    "duration": duration,
                    "language": params.cot_vocal_language if params.cot_vocal_language != "unknown" else None,
                    "caption": params.cot_caption or None,
                },
            }


def serve(args):
    engine = Engine(args)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, status, payload):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/health":
                return self.reply(200, {"ok": True, "dit": engine.dit_name, "lm": args.lm})
            self.reply(404, {"error": "inconnu"})

        def do_POST(self):
            if self.path != "/generate":
                return self.reply(404, {"error": "inconnu"})
            try:
                req = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
                self.reply(200, engine.generate(req))
            except ValueError as error:
                self.reply(400, {"error": str(error)})
            except Exception as error:  # noqa: BLE001 : tout échec remonte à Harn
                engine.torch.cuda.empty_cache()
                self.reply(500, {"error": f"{type(error).__name__}: {error}"[:600]})

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"ACE-Step prêt sur le port {args.port}", flush=True)
    server.serve_forever()


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--port", type=int, required=True)
    s.add_argument("--repo", required=True)
    s.add_argument("--turbo", required=True)
    s.add_argument("--base", default="")
    s.add_argument("--lm", required=True)
    d = sub.add_parser("download")
    d.add_argument("--components", required=True)
    d.add_argument("--sources", default="{}")
    args = parser.parse_args()
    os.environ.setdefault("ACESTEP_LM_BACKEND", "pt")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    if args.cmd == "download":
        return download([c for c in args.components.split(",") if c], json.loads(args.sources))
    os.environ.setdefault("MIOPEN_FIND_MODE", "FAST")
    # bf16 : en float32 (le défaut d'ACE-Step sous ROCm) le modèle XL et le LM 4B ne tiennent pas
    # dans 32 Go. Validé sur une R9700 (gfx1201) le 2026-12-13.
    os.environ.setdefault("ACESTEP_ROCM_DTYPE", "bfloat16")
    pick_device()
    serve(args)


if __name__ == "__main__":
    main()
