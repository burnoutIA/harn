// Les modèles de musique que Harn sait servir, tous par ACE-Step 1.5 (src/music.mjs) : un seul
// moteur, un seul dossier de poids partagé (models/music/checkpoints, la disposition d'ACE-Step).
// Un modèle de Harn est un jeu de composants d'ACE-Step :
//   - turbo : le modèle de diffusion des chansons (texte → musique, reprise, retouche d'un passage),
//     8 étapes ;
//   - base : celui des pistes d'un instrument (lego : ajouter une basse à ce qui existe ; extract :
//     isoler une piste ; complete : compléter avec des instruments), que seul le modèle de base sait
//     faire, 50 étapes ;
//   - lm : le modèle de langue qui écrit la structure du morceau (tempo, tonalité, plan) avant la
//     diffusion.
// Le dépôt principal (ACE-Step/Ace-Step1.5 : VAE, encodeur de texte, turbo 2B, LM 1.7B) est
// toujours téléchargé : ACE-Step refuse de démarrer sans lui.

export const MAIN_COMPONENTS = ['acestep-v15-turbo', 'vae', 'Qwen3-Embedding-0.6B', 'acestep-5Hz-lm-1.7B'];

export const MUSIC_MODELS = [
  {
    id: 'ace-step-1.5-xl',
    name: 'ACE-Step 1.5 XL',
    tagline: 'Chansons avec voix ou instrumentales, jusqu’à 10 minutes, et pistes d’un instrument posées sur un morceau existant. La meilleure qualité.',
    license: 'MIT',
    repo: 'ACE-Step/acestep-v15-xl-turbo',
    turbo: 'acestep-v15-xl-turbo',
    base: 'acestep-v15-xl-base',
    lm: 'acestep-5Hz-lm-4B',
    // Poids en float32 sur Hugging Face : 20 Go par modèle de diffusion XL, 8 Go pour le LM 4B,
    // plus le dépôt principal (9,5 Go).
    gigabytes: 57,
    // Mesuré sur une R9700 (2026-12-13), en bf16 : pic de 20,2 Go alloués par PyTorch avec le
    // turbo, 23,1 Go avec le modèle de base (une piste posée sur 30 s), plus le contexte du
    // processus. 3 min de musique en ~45 s, 1 min en ~20 s ; une piste sur 30 s en ~9 s.
    needMiB: 25000,
    measured: true,
  },
  {
    id: 'ace-step-1.5',
    name: 'ACE-Step 1.5',
    tagline: 'La version 2B : mêmes possibilités que XL, plus légère et plus rapide, un cran en dessous en qualité. Pour une carte de 12 Go.',
    license: 'MIT',
    repo: 'ACE-Step/Ace-Step1.5',
    turbo: 'acestep-v15-turbo',
    base: 'acestep-v15-base',
    lm: 'acestep-5Hz-lm-1.7B',
    gigabytes: 14,
    // Estimé d'après le XL (non mesuré) : modèle 2B et LM 1.7B en bf16.
    needMiB: 11000,
    measured: false,
  },
];

export const musicModelById = (id) => MUSIC_MODELS.find((model) => model.id === id) ?? null;

// Les composants d'un modèle, dépôt principal compris : ce qu'il faut sur le disque.
export const componentsOf = (model) => [...new Set([...MAIN_COMPONENTS, model.turbo, model.base, model.lm].filter(Boolean))];

// Les tâches d'ACE-Step, et celles qui demandent le modèle de base.
export const MUSIC_TASKS = ['text2music', 'cover', 'repaint', 'lego', 'extract', 'complete'];
export const BASE_TASKS = new Set(['lego', 'extract', 'complete']);
// Les pistes qu'ACE-Step sait générer ou isoler (acestep/constants.py, TRACK_NAMES).
export const TRACKS = ['vocals', 'backing_vocals', 'drums', 'bass', 'guitar', 'keyboard', 'percussion', 'strings', 'synth', 'fx', 'brass', 'woodwinds'];
export const AUDIO_FORMATS = { flac: 'audio/flac', mp3: 'audio/mpeg', wav: 'audio/wav', opus: 'audio/ogg' };

// Ce qu'une demande dit, vérifié et ramené aux bornes d'ACE-Step. src : l'audio source déjà écrit
// sur le disque (chemin), exigé par toutes les tâches sauf text2music.
export function musicRequest(body = {}, { src = null } = {}) {
  const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
  const task = body.task ?? 'text2music';
  if (!MUSIC_TASKS.includes(task)) fail(`task : ${MUSIC_TASKS.join(', ')}`);
  const caption = String(body.caption ?? body.prompt ?? '').trim();
  const lyrics = String(body.lyrics ?? '').trim();
  if (caption.length > 512) fail('caption : 512 caractères au plus');
  if (lyrics.length > 4096) fail('lyrics : 4096 caractères au plus');
  if (task === 'text2music' && !caption && !lyrics) fail('caption : la description de la musique (genre, instruments, ambiance)');
  if (task !== 'text2music' && !src) fail(`La tâche ${task} part d’un audio : src_audio (base64 ou data URL)`);
  if (['lego', 'extract'].includes(task) && body.track && !TRACKS.includes(body.track)) fail(`track : ${TRACKS.join(', ')}`);
  const tracks = [].concat(body.tracks ?? []);
  for (const t of tracks) if (!TRACKS.includes(t)) fail(`tracks : ${TRACKS.join(', ')}`);
  const num = (value, min, max, name) => {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) fail(`${name} : entre ${min} et ${max}`);
    return n;
  };
  const format = body.format ?? 'flac';
  if (!AUDIO_FORMATS[format]) fail(`format : ${Object.keys(AUDIO_FORMATS).join(', ')}`);
  const seed = num(body.seed, 0, 2 ** 31 - 1, 'seed');
  return {
    task,
    caption,
    lyrics: body.instrumental ? '[Instrumental]' : lyrics,
    instrumental: Boolean(body.instrumental),
    bpm: num(body.bpm, 30, 300, 'bpm'),
    key: body.key ? String(body.key).slice(0, 20) : null,
    time_signature: body.time_signature ? String(body.time_signature).slice(0, 4) : null,
    language: body.language ? String(body.language).slice(0, 8) : null,
    duration: num(body.duration, 10, 600, 'duration'),
    seed: seed === null ? null : Math.floor(seed),
    steps: num(body.steps, 1, 200, 'steps'),
    track: body.track ?? null,
    tracks,
    repaint_start: num(body.repaint_start, 0, 600, 'repaint_start'),
    repaint_end: num(body.repaint_end, -1, 600, 'repaint_end'),
    cover_strength: num(body.cover_strength, 0, 1, 'cover_strength'),
    thinking: body.thinking === undefined ? true : Boolean(body.thinking),
    format,
    src_audio: src,
  };
}
