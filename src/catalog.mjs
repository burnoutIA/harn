// Le catalogue fermé : seulement des modèles déjà validés sur le poste de référence
// (RTX 3090, voir projets/llama) : les UkisAI, puis quelques autres passés au banc Harn. Chaque entrée porte la recette qui a gagné les bancs, pas un
// réglage générique : MTP p-min 0, KV q8_0, Flash Attention, fit avec marge, vision sur CPU.

const HF = 'https://huggingface.co';

// Les chiffres mesurés viennent de projets/llama (.MEMORY.md, docs/recette-debit-llamacpp.md,
// docs/veille-2026-10-03.md). Ils valent pour une 3090 ; l'app remesure sur la machine réelle.
export const MODELS = [
  {
    id: 'swift-bonsai2-1bit',
    name: 'Swift Bonsai 2',
    variant: '1-bit · PTQ1_0',
    tagline: 'Un 27B ternaire qui tient dans 6 Go. Le meilleur choix pour une petite carte ou sans carte graphique.',
    engine: 'prism',
    kvBytesPerToken: { f16: 65_600, q8_0: 35_000, q4_0: 18_400 },
    repo: 'ukisai/Swift-Bonsai-2-GGUF',
    files: [{ name: 'Swift-Bonsai-2-PTQ1_0.gguf', bytes: 5_947_000_000 }],
    needs: { vramGiB: 0, ramGiB: 8 },
    fullGpuVramGiB: 7.5,
    contextByVram: [[0, 16384], [8, 32768]],
    quality: 70,
    paramsB: 27,
    reasoning: true,
    vision: false,
    sampling: { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, repeat_penalty: 1.0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: null,
  },
  {
    id: 'swift-bonsai2-2bit',
    name: 'Swift Bonsai 2',
    variant: '2-bit · PQ2_0',
    tagline: 'La version 2-bit de Bonsai : plus juste que le 1-bit, toujours très légère.',
    engine: 'prism',
    kvBytesPerToken: { f16: 65_600, q8_0: 35_000, q4_0: 18_400 },
    repo: 'ukisai/Swift-Bonsai-2-GGUF',
    files: [{ name: 'Swift-Bonsai-2-PQ2_0.gguf', bytes: 7_206_000_000 }],
    needs: { vramGiB: 0, ramGiB: 12 },
    fullGpuVramGiB: 9,
    contextByVram: [[0, 16384], [10, 32768], [12, 65536]],
    quality: 74,
    paramsB: 27,
    reasoning: true,
    vision: false,
    sampling: { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0, repeat_penalty: 1.0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: null,
  },
  {
    id: 'swift15-q27-iq2xs-mtp',
    name: 'Swift 1.5 Qwen3.8 27B',
    variant: 'GSQ-RCO · IQ2_XS · MTP',
    tagline: 'Le 27B de référence, compressé pour les cartes de 12 Go. Pense court, code bien.',
    engine: 'llama',
    kvBytesPerToken: { f16: 65_600, q8_0: 35_000, q4_0: 18_400 },
    repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GSQ-RCO-GGUF',
    files: [{ name: 'Swift-1.5-Qwen3.8-27B-GSQ-RCO-IQ2_XS-mtp.gguf', bytes: 8_770_000_000 }],
    mmproj: { repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GGUF', name: 'mmproj-Swift-1.5-Qwen3.8-27B-F16.gguf', bytes: 930_000_000 },
    dflash: { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', name: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', bytes: 1_140_000_000 },
    needs: { vramGiB: 11.5, ramGiB: 16 },
    fullGpuVramGiB: 11.5,
    contextByVram: [[11.5, 32768], [14, 49152]],
    quality: 86,
    paramsB: 27,
    reasoning: true,
    vision: true,
    mtp: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: null,
  },
  {
    id: 'swift15-q27-iq3xxs-mtp',
    name: 'Swift 1.5 Qwen3.8 27B',
    variant: 'GSQ-RCO · IQ3_XXS · MTP',
    tagline: 'Le 27B taillé pour les cartes de 16 Go : presque la qualité du IQ3_S, avec de la place pour le contexte.',
    engine: 'llama',
    kvBytesPerToken: { f16: 65_600, q8_0: 35_000, q4_0: 18_400 },
    repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GSQ-RCO-GGUF',
    files: [{ name: 'Swift-1.5-Qwen3.8-27B-GSQ-RCO-IQ3_XXS-mtp.gguf', bytes: 10_440_000_000 }],
    mmproj: { repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GGUF', name: 'mmproj-Swift-1.5-Qwen3.8-27B-F16.gguf', bytes: 930_000_000 },
    dflash: { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', name: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', bytes: 1_140_000_000 },
    needs: { vramGiB: 15, ramGiB: 16 },
    fullGpuVramGiB: 15,
    contextByVram: [[15, 65536], [20, 131072]],
    quality: 91,
    paramsB: 27,
    reasoning: true,
    vision: true,
    mtp: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: null,
  },
  {
    id: 'swift15-q27-iq3s-mtp',
    name: 'Swift 1.5 Qwen3.8 27B',
    variant: 'GSQ-RCO · IQ3_S · MTP',
    tagline: 'Le meilleur 27B validé : qualité 95/100, 131k de contexte et la vision sur une carte de 24 Go.',
    engine: 'llama',
    kvBytesPerToken: { f16: 65_600, q8_0: 35_000, q4_0: 18_400 },
    repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GSQ-RCO-GGUF',
    files: [{ name: 'Swift-1.5-Qwen3.8-27B-GSQ-RCO-IQ3_S-mtp.gguf', bytes: 12_120_000_000 }],
    mmproj: { repo: 'ukisai/Swift-1.5-Qwen3.8-27B-GGUF', name: 'mmproj-Swift-1.5-Qwen3.8-27B-F16.gguf', bytes: 930_000_000 },
    dflash: { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', name: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', bytes: 1_140_000_000 },
    needs: { vramGiB: 19, ramGiB: 16 },
    fullGpuVramGiB: 19,
    contextByVram: [[19, 65536], [22, 131072]],
    quality: 95,
    paramsB: 27,
    reasoning: true,
    vision: true,
    mtp: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'RTX 3090', tps4k: 82.4, tps100k: 58.7, note: 'llama.cpp b11203, MTP5 p-min 0, KV q8_0, vision CPU' },
  },
  {
    id: 'swift15-flashnext-iq2xs-strata',
    name: 'Swift 1.5 Qwen3.8 Flash-Next',
    variant: 'GSQ-RCO · IQ2_XS · Strata',
    tagline: 'Le grand MoE de 125B sur un PC de joueur, grâce à Strata. Plus rapide et plus fort que le 27B quand la RAM suit.',
    engine: 'strata',
    strataModel: 'IQ2_XS',
    // Go d'experts (« arena_gb » de setup.py de Strata) : décide si le mode faible RAM suffit.
    arenaGB: 35.5,
    repo: 'ukisai/Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-GGUF',
    files: [
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ2_XS-00001-of-00002.gguf', bytes: 39_790_000_000 },
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ2_XS-00002-of-00002.gguf', bytes: 28_360_000_000 },
    ],
    needs: { vramGiB: 11.5, ramGiB: 48, nvidiaCc: 7.5 },
    contextByVram: [[11.5, 65536], [20, 131072]],
    quality: 94,
    paramsB: 125,
    sparse: true,
    reasoning: true,
    vision: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'high'],
    evidence: { gpu: 'RTX 3090', tps4k: 70.7, note: 'Strata 0.1.27, ancien profil' },
  },
  {
    id: 'swift15-flashnext-iq3xxs-strata',
    name: 'Swift 1.5 Qwen3.8 Flash-Next',
    variant: 'GSQ-RCO · IQ3_XXS · Strata',
    tagline: 'Le plus fort du catalogue : MoE 125B en IQ3_XXS, plus de 100 tok/s sur une 3090.',
    engine: 'strata',
    strataModel: 'IQ3_XXS',
    arenaGB: 42.9,
    repo: 'ukisai/Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-GGUF',
    files: [
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf', bytes: 39_790_000_000 },
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_XXS-00002-of-00002.gguf', bytes: 36_180_000_000 },
    ],
    needs: { vramGiB: 11.5, ramGiB: 48, nvidiaCc: 7.5 },
    contextByVram: [[15, 65536], [20, 131072]],
    quality: 97,
    paramsB: 125,
    sparse: true,
    reasoning: true,
    vision: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'high'],
    evidence: { gpu: 'RTX 3090', tps4k: 107.5, tps24k: 117.6, tps100k: 86.2, note: 'Strata 0.1.38, --pcie-frac 0.35, KV int8' },
  },
  {
    id: 'swift15-flashnext-iq3s-strata',
    name: 'Swift 1.5 Qwen3.8 Flash-Next',
    variant: 'GSQ-RCO · IQ3_S · Strata',
    tagline: 'La taille la plus juste du Flash-Next (3,5 bits, au niveau du modèle complet d’après Strata), pour un PC de 64 Go de RAM ou plus.',
    engine: 'strata',
    strataModel: 'IQ3_S',
    // arena_gb de setup.py (Strata 0.2.21) ; ram_gb y vaut 62.
    arenaGB: 50.3,
    repo: 'ukisai/Swift-1.5-Qwen3.8-Flash-Next-GSQ-RCO-GGUF',
    files: [
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S-00001-of-00002.gguf', bytes: 44_900_816_736 },
      { name: 'Swift-Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S-00002-of-00002.gguf', bytes: 38_842_920_384 },
    ],
    needs: { vramGiB: 11.5, ramGiB: 62, nvidiaCc: 7.5 },
    contextByVram: [[15, 65536], [20, 131072]],
    quality: 99,
    paramsB: 125,
    sparse: true,
    reasoning: true,
    vision: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'high'],
    // R9700, 128k, réflexion coupée : code 110, édition 99, prose 72, 28k 80 tok/s, prompt ~3 350 tok/s
    // (l'IQ2_XS au même Strata : 144 / 144 / 84 / 106).
    evidence: { gpu: 'Radeon AI PRO R9700', tps4k: 110, note: 'Strata 0.2.21, réglages de l’installeur, code' },
  },

  {
    id: 'flashnext-coder-iq1m-strata',
    name: 'Qwen3.8 Flash-Next Coder',
    variant: 'GSQ-RCO · IQ1_M · Strata',
    tagline: 'Le grand MoE réduit au code par ISTA-DASLab (la moitié des experts) : tient avec 32 Go de RAM. Plus faible hors du code.',
    engine: 'strata',
    strataFamily: 'coder',
    strataModel: 'IQ1_M',
    arenaGB: 23.4,
    repo: 'ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-Coder-GGUF',
    files: [
      { name: 'IQ1_M/Qwen3.8-Flash-Next-GSQ-RCO-IQ1_M-00001-of-00002.gguf', bytes: 29_608_446_496, sha256: 'e11083ba855e7666b48ea3f2db6a9c3a20c18751a012cc24f948de91b7087fad' },
      { name: 'IQ1_M/Qwen3.8-Flash-Next-GSQ-RCO-IQ1_M-00002-of-00002.gguf', bytes: 28_800_138_432, sha256: '316b46f3a2dbd68c900f43136ab9449f9dcc3725dfd8c794847c204bc161e113' },
    ],
    needs: { vramGiB: 11.5, ramGiB: 32, nvidiaCc: 7.5 },
    contextByVram: [[11.5, 65536], [20, 131072]],
    // 91 % du score SWE-bench Verified du modèle complet (chiffre des auteurs) ; en dessous ailleurs.
    quality: 88,
    paramsB: 65,
    sparse: true,
    reasoning: true,
    vision: true,
    sampling: { temperature: 0.7, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'high'],
    evidence: { gpu: 'RTX 5070', tps4k: 55, note: 'README Strata (moteur 0.1.26, 64 Go de RAM), pas encore mesuré par Harn' },
  },

  // ── Hors UkisAI, validés sur le poste de référence (banc Harn v3, RTX 3090) ──
  {
    id: 'qwen3-8-27b-gguf-ud-q4-k-m',
    name: 'Qwen3.8-27B',
    variant: 'UD-Q4_K_M · MTP',
    tagline: 'Le 27B officiel de Qwen, quantifié par Unsloth. La référence sans retouche, vision comprise.',
    engine: 'llama',
    repo: 'unsloth/Qwen3.8-27B-GGUF',
    files: [{ name: 'Qwen3.8-27B-UD-Q4_K_M.gguf', bytes: 16_464_440_224, sha256: '322e194ff79741c7baa497c240f677f54b201b0efab44ca8e50f122b39123482' }],
    // Le brouillon DFlash2 de z-lab : le meilleur réglage mesuré sur R9700 (RDNA Boosts, n=4 à 6).
    // Le Q8_0 ne devine pas mieux et calcule plus lentement.
    dflash: { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', name: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', bytes: 1_143_006_816, sha256: '1a25c56858e1ebe93f2718ac1d49d1151f9323325c1bbfd6209370f4db131ebd' },
    mmproj: { repo: 'unsloth/Qwen3.8-27B-GGUF', name: 'mmproj-F16.gguf', bytes: 927_607_488, sha256: 'cbb841a9ee0636b2ec172f5bb8df2ea8dfeb01e90fe7c6126581d662a0b4e43e' },
    kvBytesPerToken: { f16: 69_632, q8_0: 36_992, q4_0: 19_584 },
    needs: { vramGiB: 0, ramGiB: 16 },
    fullGpuVramGiB: 19.1,
    contextByVram: [[0, 32768]],
    quality: 95,
    paramsB: 27,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: null,
    // presence_penalty 1,5 (conseil Qwen en réflexion) : à 0, la réflexion tournait en rond sur
    // de longues sessions d'agent (16-20k tokens répétés, aucune réponse finale).
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'RTX 3090', tps128k: 70.7, note: 'banc Harn : 128k · KV q8_0 · MTP3, intelligence 100' },
  },
  {
    // Le même 27B, servi par HyperQwen (vLLM 0.31 patché par syv-ai pour les cartes de 24 Go) :
    // W4A16 AutoRound, KV int8 lu par pthfa, et l'anticipation retenue au banc : DFlash2 quand la
    // carte est libre, sinon MTP avec un vocabulaire de brouillon recompté en français
    // (src/assets/hyperqwen-draft-vocab-fr.json : +24 % sur des réponses françaises).
    id: 'qwen3-8-27b-hyperqwen',
    name: 'Qwen3.8-27B',
    variant: 'W4A16 · HyperQwen',
    tagline: 'Le 27B officiel servi par HyperQwen (vLLM patché pour la 3090) : 131k de contexte, une centaine de tok/s en français.',
    engine: 'hyperqwen',
    repo: 'dbirks/Qwen3.8-27B-W4A16-AutoRound',
    // Pas de fichier unique : les poids (19,5 Go) et l'environnement Python de vLLM (~20 Go),
    // installés par installHyperQwen. Ce total sert au contrôle de place sur le disque.
    files: [{ name: 'Qwen3.8-27B-W4A16-AutoRound', bytes: 42_000_000_000 }],
    needs: { vramGiB: 23, ramGiB: 32, nvidiaCc: 8.6 },
    contextByVram: [[23, 131072]],
    quality: 95,
    paramsB: 27,
    reasoning: true,
    // La vision désactive pthfa, qui fait la vitesse en contexte long : servi sans.
    vision: false,
    moe: null,
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'RTX 3090', tps4k: 99.4, tps128k: 68.4, note: 'HyperQwen ce9615c, MTP CTX=long 131k, KV int8 pthfa, brouillon FR' },
  },
  {
    // Le même 27B pour les Radeon RDNA4, servi par vllm-radiance (deadcode) dans Podman : MXFP4
    // W4A8 d'AMD (Quark), KV fp8, DFlash2 K7 avec tête de brouillon INT2, vision comprise. Cache KV
    // imposé et deux correctifs de Harn (src/assets/radiance) : sans eux, 128k et vision ne tiennent
    // pas ensemble dans 32 Go.
    id: 'qwen3-8-27b-radiance',
    name: 'Qwen3.8-27B',
    variant: 'MXFP4 · Radiance',
    tagline: 'Le 27B officiel servi par vLLM Radiance sur Radeon RDNA4 : 128k de contexte et la vision, ~120 tok/s sur une R9700.',
    engine: 'radiance',
    repo: 'amd/Qwen3.8-27B-Quark-AWQ-MXFP4',
    // Les poids (19,8 Go), le brouillon DFlash2 (2,1 Go) et l'image du moteur (~10 Go), installés
    // par installRadiance. Ce total sert au contrôle de place sur le disque.
    files: [{ name: 'Qwen3.8-27B-Quark-AWQ-MXFP4', bytes: 32_000_000_000 }],
    needs: { vramGiB: 30, ramGiB: 32 },
    contextByVram: [[30, 131072]],
    quality: 95,
    paramsB: 27,
    reasoning: true,
    vision: true,
    moe: null,
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 173, tps128k: 139, note: 'vllm-radiance b73bf3e, DFlash2 K7, KV fp8, vision, 128k ; ~97k de prompt : 139 tok/s ; intelligence 100' },
  },
  {
    // Inkling 2 Mini (Thinking Machines, Apache 2.0) servi par notre moteur sur mesure : strata-ink2
    // en CUDA d'origine sur NVIDIA, porté en HIP sur Radeon (burnoutIA/moteurs, installInk2), sur le
    // checkpoint officiel NVFP4 + MXFP8. 3090 : 94 tok/s à 131k, 89 après 8k de prompt (llama.cpp 54). Deux
    // fois plus rapide que llama.cpp sur une R9700 (67 contre 33 tok/s sans spéculation) et validé
    // contre lui : les sorties gloutonnes ne divergent que sur des quasi-égalités.
    // Vision : l'encodeur de llama.cpp seul (build-vision.sh, mmproj d'Unsloth), dont les vecteurs
    // prennent la place du token image dans le moteur. Sur la Radeon, en HIP ; sur NVIDIA, sur le
    // processeur, la 3090 gardant sa mémoire pour 131k (640 x 488 : 0,9 s ; plafond 1 024 vecteurs, 5 s).
    // Les empreintes : celles de Hugging Face (LFS), et celle du gabarit relevée sur le commit
    // ed40e7d du dépôt (un fichier hors LFS, dont Hugging Face ne publie pas l'empreinte).
    id: 'inkling-2-mini-ink2',
    name: 'Inkling 2 Mini',
    variant: 'NVFP4 · moteur sur mesure',
    tagline: 'Le MoE en boucle de Thinking Machines, servi par le moteur sur mesure de Harn (RTX série 30 et plus, Radeon RDNA4) : 131k de contexte et la vision, ~94 tok/s sur une 3090, ~67 sur une R9700, presque deux fois llama.cpp.',
    engine: 'ink2',
    repo: 'thinkingmachines/Inkling-2-Mini',
    files: [
      { name: 'model-00001-of-00001.safetensors', bytes: 19_526_019_168, sha256: '65e60f51aa1284d4fb022584908c315270334d991828bb774af60584523539d1' },
      { name: 'mtp.safetensors', bytes: 635_801_416, sha256: '7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2' },
      { name: 'tokenizer.json', bytes: 26_178_678, sha256: '7f332727f9a3f093dd452a39cc978e6757627e5dad1b0673aa4e75174f236dd6' },
      { name: 'chat_template.jinja', bytes: 6868, sha256: '53a9035f3255945704b5857657cfb00c1165090c0641c4f782a0cbf268cc16dc' },
    ],
    mmproj: { repo: 'unsloth/Inkling-2-Mini-GGUF', name: 'mmproj-BF16.gguf', bytes: 641_805_760, sha256: '2c165c78790e78a3f45a2d1e9e931083e52ee69d45ff2a0dc9c281fdf1a666e7' },
    // 131k : 21,4 Gio sur la carte (poids 16,7, KV f16 des 8 passages en attention globale).
    needs: { vramGiB: 24, ramGiB: 32 },
    contextByVram: [[24, 131072]],
    // Banc d'intelligence Harn du même modèle sous llama.cpp : 115 (UD-Q4_K_XL) à 123 (UD-Q8_K_XL).
    quality: 115,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    // generation_config.json : température 1, rien d'autre ; l'effort est dans le prompt.
    sampling: { temperature: 1, top_p: 1, top_k: 0, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 67, note: 'strata-ink2 HIP bf6086a, KV f16, 131k : 68-70 tok/s en contexte court, 64,8 après 7k de prompt (llama.cpp : 33, et 39,5 avec DSpark)' },
  },
  {
    // Inkling 2 Mini servi par Strata 0.2.21 : son moteur Inkling (strata-inkling, CUDA ou HIP, compilé
    // ici, installStrataInkling) et ses packs .strata (strata-engine/Inkling-2-Mini-Strata, commit
    // 04996a1), avec l'encodeur d'image Vision.strata et le brouillon DSpark embarqué. SQ-10 : 10,5 Go,
    // le même mot que le modèle d'origine dans 92 % des cas (perplexité WikiText-2 6,46 contre 6,14).
    // Mesuré le 2026-11-25 sur une R9700, sans brouillon : 78 tok/s, 59 après 34k de prompt,
    // préremplissage ~1 900 tok/s (ink2 : 65, 57, ~470). DSpark n'y gagne rien.
    id: 'inkling-2-mini-sq-10',
    name: 'Inkling 2 Mini',
    variant: 'SQ-10 · Strata',
    tagline: 'Le MoE en boucle de Thinking Machines dans le pack compact de Strata (10,5 Go), servi par le moteur Inkling de Strata : 131k et la vision, ~78 tok/s et ~1 900 tok/s de lecture des prompts sur une R9700.',
    engine: 'strata-inkling',
    repo: 'strata-engine/Inkling-2-Mini-Strata',
    strataFile: 'Inkling-2-Mini-SQ-10.strata',
    strataVision: 'Inkling-2-Mini-Vision.strata',
    files: [
      { name: 'Inkling-2-Mini-SQ-10.strata', bytes: 10_471_526_400, sha256: 'ac4d452ad03e4930abd9d46f9c5eec22b2f75a1da45a1e49bd24ccd58b065934' },
      { name: 'Inkling-2-Mini-Vision.strata', bytes: 636_526_592, sha256: '6589eff47f9c20bc3a032faa3d449f10bf4f04a84cc6b2ee8a44d51d2b6fc677' },
      // Le tokenizer et le gabarit du modèle d'origine (les mêmes que ceux de la fiche ink2), que l'outil
      // de Strata convertit pour son serveur ; l'empreinte du gabarit relevée au commit 04996a1 du dépôt.
      { name: 'tokenizer.json', bytes: 26_178_678, sha256: '7f332727f9a3f093dd452a39cc978e6757627e5dad1b0673aa4e75174f236dd6' },
      { name: 'chat_template.jinja', bytes: 6868, sha256: '53a9035f3255945704b5857657cfb00c1165090c0641c4f782a0cbf268cc16dc' },
    ],
    // 131k : ~15 Gio sur la carte (pack 9,8, KV f16, encodeur d'image) ; au-delà, Strata garde une
    // partie du KV global en RAM.
    needs: { vramGiB: 16, ramGiB: 32 },
    contextByVram: [[16, 131072]],
    // Estimation (le banc d'intelligence la remplace) : un peu sous le SQ-20, sans perte.
    quality: 110,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    sampling: { temperature: 1, top_p: 1, top_k: 0, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 78, note: 'strata-inkling 0.1.67 HIP (Strata 2af30cc), SQ-10, KV f16, 131k, sans brouillon : 77-79 tok/s en court, 59 après 34k ; préremplissage ~1 900 tok/s' },
  },
  {
    // Le pack SQ-20 de Strata : sans perte contre le modèle d'origine (KLD 0, même mot à 100 %), 19,35 Go,
    // pour une carte de 24 Go. Mesuré le 2026-11-25 sur une 3090 : 84 tok/s sans brouillon (70 après
    // 34k), et avec DSpark 115 en code, 108 en édition, 77 en prose ; préremplissage ~1 830 tok/s
    // (ink2 : 93 / 80, ~570). Sur une R9700 : 72 tok/s, préremplissage ~950 (le SQ-10 y est meilleur).
    // À 131k, la 3090 garde ~63k de KV global sur la carte et le reste en RAM.
    id: 'inkling-2-mini-sq-20',
    name: 'Inkling 2 Mini',
    variant: 'SQ-20 · Strata',
    tagline: 'Le MoE en boucle de Thinking Machines dans le pack sans perte de Strata (19,35 Go), servi par le moteur Inkling de Strata : 131k et la vision ; sur une 3090, ~115 tok/s en code avec DSpark et ~1 800 tok/s de lecture des prompts.',
    engine: 'strata-inkling',
    repo: 'strata-engine/Inkling-2-Mini-Strata',
    strataFile: 'Inkling-2-Mini-SQ-20.strata',
    strataVision: 'Inkling-2-Mini-Vision.strata',
    files: [
      { name: 'Inkling-2-Mini-SQ-20.strata', bytes: 19_346_685_952, sha256: '0bbfd52344f0dd4779a7807b5f73554a812f24c035e6877b63cd0d499f7e1b97' },
      { name: 'Inkling-2-Mini-Vision.strata', bytes: 636_526_592, sha256: '6589eff47f9c20bc3a032faa3d449f10bf4f04a84cc6b2ee8a44d51d2b6fc677' },
      // Le tokenizer et le gabarit du modèle d'origine (les mêmes que ceux de la fiche ink2), que l'outil
      // de Strata convertit pour son serveur ; l'empreinte du gabarit relevée au commit 04996a1 du dépôt.
      { name: 'tokenizer.json', bytes: 26_178_678, sha256: '7f332727f9a3f093dd452a39cc978e6757627e5dad1b0673aa4e75174f236dd6' },
      { name: 'chat_template.jinja', bytes: 6868, sha256: '53a9035f3255945704b5857657cfb00c1165090c0641c4f782a0cbf268cc16dc' },
    ],
    // 131k sur une 3090 : 23 Go sur la carte, ~2 Go de KV en RAM.
    needs: { vramGiB: 24, ramGiB: 32 },
    contextByVram: [[24, 131072]],
    // Sans perte : le banc d'intelligence du modèle sous llama.cpp, 115 (UD-Q4_K_XL) à 123 (UD-Q8_K_XL).
    quality: 115,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    sampling: { temperature: 1, top_p: 1, top_k: 0, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'NVIDIA GeForce RTX 3090', tps4k: 84, note: 'strata-inkling 0.1.67 CUDA sm_86 (Strata 2af30cc), SQ-20, KV f16, 131k : 84 tok/s sans brouillon, 70 après 34k ; DSpark : 115 en code, 77 en prose ; préremplissage ~1 830 tok/s' },
  },
  {
    // Inkling 2 Mini servi par Radiance (StillDeadcode, C++/HIP pour RDNA4, 2.5.0, installRadianceNative), dans
    // le conteneur .rad de l'auteur de Radiance : les 128 experts routés en IQR-V4 (quatre bits « trellis »
    // calibrés GPTQ), l'attention en int8 tourné, le brouillon DFlash2 d'incoai (sept tokens par passe) et
    // l'encodeur d'image bf16. KL moyen 0,0066 contre les poids publiés (97,6 % du premier choix).
    // R9700, 2026-12-06, banc de Harn : 153 tok/s (code 156, prose 145, 149 à 35k), sans brouillon 77 ; IQ 118.
    // Avant (2026-11-26, PR Tangenius/radiance#1) : le conteneur int8 + DSpark de gostar77, que la 2.5.0 ne
    // sert plus (« DSpark drafter … is not served ») : 113 tok/s au banc, IQ 108-119.
    id: 'inkling-2-mini-radiance',
    name: 'Inkling 2 Mini',
    variant: 'IQ4R-V4 + DFlash2 · Radiance',
    tagline: 'Le MoE en boucle de Thinking Machines servi par Radiance, le moteur natif RDNA4 de StillDeadcode : 150k, la vision et le brouillon DFlash2.',
    engine: 'radiance-native',
    repo: 'StillDeadcode/inkling-2-mini-iq4r-v4',
    files: [
      { name: 'inkling-2-mini-iq4r-v4.rad', bytes: 15_496_360_448, sha256: '1522e6d7e0432cd8308ba0478a969d678648d0245983d05e964caecb4b03dcc9' },
    ],
    // Sur une R9700 : 14,4 Gio de conteneur, le reste au cache KV int8 (quatre conversations de 150k).
    // Mesuré sur 32 Go seulement.
    needs: { vramGiB: 30, ramGiB: 32 },
    contextByVram: [[30, 153600]],
    // Cache KV int8 : une conversation de 150k tient 17,06 Gio de la carte, quatre ~24,8 (R9700, 2026-12-08).
    // Dans un combo avec la voix (combo.mjs), une seule.
    kvBytesPerToken: { i8: 18_050 },
    quality: 118,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 153, note: 'Radiance 2.5.0 + correctifs Spizzerp, HIP gfx1201, ROCm 10.1, KV i8, DFlash2 7 adaptatif, 150k : banc 153 tok/s (code 156, prose 145, 149 à 35k), sans brouillon 77 ; préremplissage ~5 500 tok/s ; IQ 118' },
  },
  {
    // Qwen4-35B-A3B servi par Radiance 2.5.0 et les correctifs de Spizzerp (installRadianceNative), dans le
    // conteneur .rad de davetha : experts en quatre bits « trellis » calibrés GPTQ (IQ4R-V4), entrées du tronc
    // en 5 bits, le reste en int8 tourné, la tour de vision et la tête MTP gardées, le brouillon DFlash2 de
    // RadixArk ajouté sans requantifier la base. La table n-gram (engram, 19 Gio) et l'embedding restent en
    // RAM, épinglés. Mesuré le 2026-12-06 sur une R9700 (température 1, réflexion coupée) : ~319 tok/s en
    // code, ~199 en prose, prompt de 19k lu à ~9 600 tok/s puis 210 tok/s ; vision juste ; IQ de Harn 124.
    // La même machine sous llama.cpp RDNA Boosts (fiche qwen4-35b-a3b-gguf-ud-q5-k-xl) : 103 tok/s, IQ 124.
    id: 'qwen4-35b-a3b-radiance',
    name: 'Qwen4-35B-A3B',
    variant: 'IQ4R-V4 + DFlash2 · Radiance',
    tagline: 'Le MoE vision d’Alibaba (35B, 3B actifs) servi par Radiance, le moteur natif RDNA4 : 200k, la vision et le brouillon DFlash2, ~300 tok/s en code et ~9 600 tok/s de lecture des prompts sur une R9700.',
    engine: 'radiance-native',
    radianceArms: 'qwen4',
    repo: 'davetha/Qwen4-35B-A3B-Radiance-IQ4R-V4-DFlash2',
    files: [
      { name: 'qwen4-35b-a3b-iq4r-v4-df2.rad', bytes: 42_790_420_480, sha256: '4c352ed3c09b60c9f5846059f29b21cf05da381ecc34822845ef3a1cf98924d1' },
    ],
    // Sur une R9700 : 18,5 Gio de poids, 8,7 Gio de cache KV int8 (quatre conversations de 200k) ; en RAM,
    // ~23 Gio épinglés (la table n-gram, l'embedding, les points de reprise des prompts).
    needs: { vramGiB: 30, ramGiB: 48 },
    contextByVram: [[30, 200000]],
    // Relevés au chargement (journal du 2026-12-17) : 18,53 Gio de poids sur la carte, 10,70 Kio de cache par
    // token. Seul dans un combo (une conversation), il laisse ~10 Gio : de quoi loger une voix.
    cardWeightsGiB: 18.53,
    // Dans un combo, 13,1 Gio au lieu de 22 : les experts les moins demandés passent en RAM (6,4 Gio sur 15,2
    // restent sur la carte). Avec Qwen3-TTS 1.7B (8 000 Mio), 21 Gio en tout. R9700, 2026-12-19, température 1 :
    // code 197-328 tok/s (280-334 tout sur la carte), prose 157-196, prompt de 19k lu à ~6 200 tok/s (9 500).
    // seqs : deux conversations (un agent et celui qui parle pour lui), 1 400 Mio de cache pour la seconde.
    combo: { context: 131072, cardMiB: 14_800, seqs: 2 },
    kvBytesPerToken: { i8: 10_957 },
    quality: 124,
    paramsB: 35,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: { experts: 256, used: 8 },
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0 },
    // Le gabarit de Qwen4 ne connaît que low, high (son défaut) et xhigh ; medium devient high (passerelle).
    reasoningLevels: ['low', 'high', 'xhigh'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 319, note: 'Radiance 2.5.0 + 6 correctifs Spizzerp, HIP gfx1201, ROCm 10.1, KV i8, DFlash2 + copies, 200k × 4 : code ~319 tok/s, prose ~199 (température 1) ; préremplissage ~9 600 tok/s' },
  },
  {
    // NemoChonk Nano 95B-A7B (Mistral, 2026-12-17) sous Radiance 2.10.1 + la PR #1394, pas encore fusionnée :
    // une version de Radiance à part (radianceBuild, installRadianceNemochonk), compilée et lancée dans la
    // bulle, sans toucher à celle d'Inkling et de Qwen4. Les experts restent dans leur format d'origine
    // (MXFP4) : ~15 Gio sur la carte, le reste en RAM. Le tronc, en 16 bits dans le conteneur, est servi en
    // 8 bits par un fichier d'appoint que Harn fabrique (rad-sidecar), comme Mistral le sert (MXFP8) : relu à
    // chaque token, il freinait tout. Depuis le soir du 2026-12-18, la couche de sortie y est aussi : code
    // 79-85 tok/s contre 68-72 (51-57 tout en 16 bits), prose 67-76, prompt de 17,5k lu à ~3 350 tok/s, IQ de
    // Harn 124 (123 avant). Les projections des experts et l'indexeur en 8 bits n'ajoutent rien, MTP 3 perd.
    // Banc de Harn : code 75, prose 68, 68 après un long contexte ; image, outil et réflexion max vérifiés.
    id: 'nemochonk-nano-95b-a7b-radiance',
    name: 'NemoChonk Nano 95B',
    variant: 'MXFP4 + tronc 8 bits · MTP · Radiance',
    tagline: 'Expérimental. Le MoE de Mistral (95B, 7B actifs) dans son 4 bits d’origine, experts partagés entre la carte et ~48 Go de RAM : 131k, ~70-80 tok/s sur une R9700.',
    engine: 'radiance-native',
    radianceBuild: 'nemochonk',
    radianceArms: 'nemochonk',
    repo: 'fernlabs/nemochonk-nano-95b-a7b-preview-native',
    files: [
      { name: 'nemochonk-nano-native.rad', bytes: 63_139_196_928, sha256: 'f5a6aadb1a269b41728b8ce0e8d1aca5faa22b66ff82c232a7dd7c80c8860809' },
    ],
    needs: { vramGiB: 30, ramGiB: 64 },
    contextByVram: [[30, 131072]],
    quality: 124,
    paramsB: 95,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: { experts: 512, used: 10 },
    sampling: { temperature: 1, top_p: 1, top_k: 0, min_p: 0.005 },
    reasoningLevels: ['low', 'high', 'max'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 71, note: 'Radiance 2.10.1 + PR 1394 (8883f39), HIP gfx1201, ROCm 10.1, MXFP4, tronc et sortie 8 bits, KV bf16, MTP 2, 131k : banc 71 tok/s (code 75, prose 68, 68 en contexte long), 79-85 en code sur nos essais ; préremplissage ~3 550 tok/s ; IQ 124' },
  },
  {
    // Muse Glimmer 1.5 30B (Meta, dense) sous Radiance 2.11.0, deux PR et deux correctifs (installRadianceGlimmer),
    // une version à part (radianceBuild), compilée et lancée dans la bulle. Poids de Danielkgr : tronc en 4 bits
    // « trellis » calibré GPTQ (IQ4R), sortie et brouillon DFlash2 en int8, vision en bf16.
    // Mesuré le 2026-12-22 sur une R9700, mêmes questions, température 1 : code 185 tok/s, prose 51, réécriture
    // d'un fichier 109, prompt de 23k lu à ~2 800 tok/s ; llama.cpp officiel b13586 (Vulkan, Q4_K de Meta, DFlash
    // n=7) : 132, 47, 104 et ~1 100. IQ de Harn 124, image juste. ~10 % de plus avec un tronc à 3 bits qu'il
    // faudrait fabriquer ici (Spizzerp), un peu moins fidèle : écarté.
    id: 'muse-glimmer-1-5-30b-radiance',
    name: 'Muse Glimmer 1.5 30B',
    variant: 'IQ4R + DFlash2 · Radiance',
    tagline: 'Le modèle dense de Meta (30B, vision) pour le code et les agents, servi par Radiance, le moteur natif RDNA4 : 200k et le brouillon DFlash2, ~185 tok/s en code et ~2 800 tok/s de lecture des prompts sur une R9700.',
    engine: 'radiance-native',
    radianceBuild: 'glimmer',
    radianceArms: 'glimmer',
    repo: 'Danielkgr/Muse-Glimmer-1.5-30B-IQ4R-Radiance',
    files: [
      { name: 'Muse-Glimmer-1.5-30B-IQ4R.rad', bytes: 24096296960, sha256: 'ab4b0d5df3a23d80851ef94325d73519c2d259b972a2940c7cf20bf5e6fb5a09' },
    ],
    // Sur une R9700 : 19,93 Gio de poids, 5,33 Gio de cache KV int8 (quatre conversations de 200k), 26,9 Gio en
    // tout ; en RAM, l'embedding épinglé (2,5 Gio).
    needs: { vramGiB: 30, ramGiB: 32 },
    contextByVram: [[30, 200000]],
    cardWeightsGiB: 19.93,
    kvBytesPerToken: { i8: 7_153 },
    quality: 124,
    paramsB: 30,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: null,
    sampling: { temperature: 1, top_p: 0.95, top_k: 64, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
    // Meta : « high ou xhigh » pour le code et les agents ; xhigh (son défaut) épuise vite la réponse en réflexion.
    reasoningDefault: 'high',
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 185, note: 'Radiance 2.11.0 + PR 1433 et 1500, HIP gfx1201, ROCm 10.1, KV i8, DFlash2 15 en bloc, 200k : code 185 tok/s, prose 51, réécriture 109 (température 1) ; préremplissage ~2 800 tok/s ; IQ 124' },
  },
  {
    // Qwen4-35B-A3B servi par Paiton r2.4 (ElioVP) : vLLM 0.29 + ROCm 10 avec leur greffon et leurs noyaux
    // HIP pour la R9700, dans une image Podman figée (installPaiton). Poids W4A8 à eux (experts 4 bits,
    // le reste 8 bits, format que seul Paiton charge), brouillon DFlash maison, KV fp8, préremplissage
    // rapide (activations 8 bits, légèrement approché) ; la table n-gram et l'embedding épinglés en RAM.
    // Mesuré le 2026-12-15 sur une R9700 (température 1, réflexion coupée) : ~380 tok/s en code, ~190 en
    // prose, prompt de 19k lu à ~14 300 tok/s puis ~190-215 tok/s ; IQ de Harn 123 (code 117).
    id: 'qwen4-35b-a3b-paiton',
    name: 'Qwen4-35B-A3B',
    variant: 'W4A8 + DFlash · Paiton',
    tagline: 'Le MoE vision d’Alibaba (35B, 3B actifs) servi par Paiton, le vLLM d’ElioVP pour la R9700 : 262k, la vision et leur brouillon DFlash, ~380 tok/s en code et ~14 000 tok/s de lecture des prompts.',
    engine: 'paiton',
    paitonImage: 'qwen4-35b-a3b',
    paitonWeights: '4bit',
    repo: 'EliovpAI/Qwen4-35B-A3B-W4A8-Paiton-RDNA4',
    // Les poids (~42 Go, téléchargés et vérifiés par l'image) et l'image (~36 Go), installés par
    // installPaiton. Ce total sert au contrôle de place sur le disque.
    files: [{ name: 'Qwen4-35B-A3B-W4A8-Paiton-RDNA4', bytes: 78_000_000_000 }],
    // Sur une R9700 : 19,4 Gio de poids, ~6,4 Gio de cache KV fp8 (~560k tokens partagés) ; ~25 Gio de RAM
    // pour le serveur (27 avec la vision).
    needs: { vramGiB: 30, ramGiB: 48 },
    contextByVram: [[30, 262144]],
    quality: 123,
    paramsB: 35,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: { experts: 256, used: 8 },
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'high', 'xhigh'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 380, note: 'Paiton r2.4 (vLLM 0.29, ROCm 10), W4A8, DFlash, KV fp8, préremplissage rapide, 262k : code ~380 tok/s, prose ~190 (température 1) ; préremplissage ~14 300 tok/s ; IQ 123' },
  },
  {
    // Inkling 2 Mini dans le fichier ATX de JakeATX, servi par llamAmpere (RTX 30 sous Linux, compilé ici) :
    // experts NVFP4 et le reste en Q8 (5,4 bits par poids), KV SJ-KVaRN 4 bits et le brouillon DSpark
    // de l'auteur, posé à côté du modèle, que llamAmpere prend seul (selfTuned). Ces fichiers ne se
    // chargent qu'avec llamAmpere. Chiffres de l'auteur (3090 Ti à 350 W, ramenés à une 3090, llamAmpere
    // v0.7.5) : 185 tok/s après 3k de prompt, 179 à 32k, 142 à 100k ; préremplissage ~2 460 tok/s à 100k ;
    // KLD 0,0032 contre le modèle d'origine (même premier mot à 98,1 %). llama.cpp officiel : 51 / 48 / 33.
    id: 'inkling-2-mini-atx-llamampere',
    name: 'Inkling 2 Mini',
    variant: 'ATX 5.4bpw + DSpark · llamAmpere',
    tagline: 'Le MoE en boucle de Thinking Machines dans le fichier ATX de JakeATX, servi par llamAmpere (RTX série 30) : 150k, la vision et le brouillon DSpark, ~185 tok/s annoncés sur une 3090.',
    engine: 'llama',
    engineOnly: 'llamampere',
    selfTuned: {
      // auto : le brouillon trouvé à côté du modèle (table arch-defaults de llamAmpere) ; plain : sans brouillon.
      arms: { auto: { label: 'réglages de llamAmpere (DSpark)', args: [] }, plain: { label: 'sans brouillon', args: ['--spec-type', 'none'] } },
    },
    repo: 'jakeatx/Inkling-2-Mini-ATX-GGUF',
    files: [
      { name: 'Inkling-2-Mini-ATX-NVFP4Q8-5.4bpw.gguf', bytes: 17_557_184_320, sha256: '866b518988bb4ef349521cb0557694c562e4d4b6df193b3f05130fa1c2f4f4c4' },
      { name: 'Inkling-2-Mini-ATX-Drafter-Q8_0.gguf', bytes: 453_522_464, sha256: '34075fcacd5b93f74c2e5ab7f31ac64de1f7a7d1c14183b9d4a51e557ea45dd2' },
    ],
    mmproj: { repo: 'jakeatx/Inkling-2-Mini-ATX-GGUF', name: 'mmproj-Inkling-2-Mini-F16.gguf', bytes: 639_348_192, sha256: 'b404b54d18491fe9ece1490640ca3296f73b70931a8f4151dad1f372b4405aa4' },
    needs: { vramGiB: 23, ramGiB: 16, nvidiaCc: 8.6 },
    contextByVram: [[23, 153600]],
    quality: 115,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    sampling: { temperature: 1, top_p: 1, top_k: 0, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'NVIDIA GeForce RTX 3090', tps4k: 185, tps100k: 142, note: 'chiffres de l’auteur : llamAmpere v0.7.5, preset 24ink, KV sjkvarn4, DSpark ; 3090 Ti à 350 W ramenée à une 3090' },
  },
  {
    // Swift Inkling 2 Mini (UkisAI, Apache 2.0) : Inkling 2 Mini ré-entraîné contre la sur-réflexion, 40 à 60 %
    // de tokens de réflexion en moins pour moins de 1 % de perte selon UkisAI (GPQA-Diamond 85,5 contre 86,7 ;
    // LiveCodeBench v6 86,0 contre 86,4). Dans le fichier ATX de JakeATX (même recette que la fiche
    // précédente, KLD 0,0033, même premier mot à 98,0 %), avec son brouillon DSpark accordé à Swift (54 %
    // d'acceptation contre 42 % avec celui d'Inkling, +8 % en génération). Le brouillon ne porte pas le nom
    // que la table de llamAmpere cherche : la commande de l'auteur, --preset 24ink et -md.
    id: 'swift-inkling-2-mini-atx-llamampere',
    name: 'Swift Inkling 2 Mini',
    variant: 'ATX 5.4bpw + DSpark · llamAmpere',
    tagline: 'Inkling 2 Mini ré-entraîné par UkisAI pour réfléchir moitié moins longtemps, dans le fichier ATX de JakeATX servi par llamAmpere (RTX série 30) : 150k, la vision et son brouillon DSpark.',
    engine: 'llama',
    engineOnly: 'llamampere',
    selfTuned: {
      arms: {
        auto: { label: 'preset 24ink (DSpark Swift)', args: ['--preset', '24ink'], draft: true },
        plain: { label: 'sans brouillon', args: ['--spec-type', 'none'] },
      },
    },
    repo: 'jakeatx/Swift-Inkling-2-Mini-ATX-24GB-5.4bpw-GGUF',
    files: [
      { name: 'Swift-Inkling-2-Mini-ATX-NVFP4Q8-5.4bpw.gguf', bytes: 17_557_184_320, sha256: '77a5cadb2989fc4bddc916aba9ab2365cda047e1b7ec5b2a27c744c7523723b5' },
      { name: 'Swift-Inkling-2-Mini-ATX-Drafter-Q8_0.gguf', bytes: 453_522_464, sha256: '4ae6c5cef560670891b1cc18ef475119d8f390cadebbef75d453292ea69aadcd', draft: true },
    ],
    mmproj: { repo: 'jakeatx/Swift-Inkling-2-Mini-ATX-24GB-5.4bpw-GGUF', name: 'mmproj-Inkling-2-Mini-F16.gguf', bytes: 639_348_192, sha256: 'b404b54d18491fe9ece1490640ca3296f73b70931a8f4151dad1f372b4405aa4' },
    needs: { vramGiB: 23, ramGiB: 16, nvidiaCc: 8.6 },
    contextByVram: [[23, 153600]],
    quality: 115,
    paramsB: 26,
    reasoning: true,
    vision: true,
    moe: null,
    // Réglages d'évaluation d'UkisAI.
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    evidence: { gpu: 'NVIDIA GeForce RTX 3090', tps4k: 137, tps100k: 142, note: 'estimation : la fiche Inkling ATX mesurée ici (137 tok/s en code), l’auteur annonce +8 % avec le brouillon Swift' },
  },
  {
    // Qwen4-35B-A3B dans le fichier ATX 24 Go de JakeATX (4,6 bits par poids, tête MTP du 7 décembre), servi par
    // llamAmpere : la table n-gram (PLE, 8 bits, 21,8 Go) passée par --ple et lue depuis le disque (rien
    // d'épinglé en RAM), le brouillon DFlash2 posé à côté du modèle (llamAmpere le prend seul à une session
    // quand il tient, sinon sa tête MTP adaptative). Ces fichiers ne se chargent qu'avec llamAmpere (v0.8.1+).
    // Chiffres de l'auteur (3090 à 350 W, v0.8.2.2, 100k de prompt) : 305 tok/s en code et agentique, 343
    // sur le mélange de six graines ; préremplissage ~5 900 tok/s ; KLD 0,017 (même premier mot à 95,8 %).
    // Strata 0.2.28 : 235 ; llama.cpp officiel : 96.
    id: 'qwen4-35b-a3b-atx-llamampere',
    name: 'Qwen4-35B-A3B',
    variant: 'ATX 4.6bpw + DFlash2 · llamAmpere',
    tagline: 'Le MoE vision d’Alibaba (35B, 3B actifs) dans le fichier ATX de JakeATX, servi par llamAmpere (RTX série 30) : 150k, la vision et DFlash2, ~300 tok/s annoncés à 100k sur une 3090.',
    engine: 'llama',
    engineOnly: 'llamampere',
    selfTuned: {
      // auto : DFlash2 à côté du modèle quand il tient ; mtp : la tête MTP adaptative seule.
      arms: { auto: { label: 'réglages de llamAmpere (DFlash2)', args: [] }, mtp: { label: 'MTP adaptatif', args: ['--spec-type', 'draft-mtp-adaptive'] } },
    },
    repo: 'jakeatx/Qwen4-35B-A3B-ATX-24GB-4.6bpw-GGUF',
    files: [
      { name: 'Qwen4-35B-A3B-ATX-24GB-4.6bpw.gguf', bytes: 20_468_150_688, sha256: '00aaab969887234d43d7029bc32aa5a8c6d13c93d2f4edab12309a1b495185aa' },
      { name: 'Qwen4-35B-A3B-Dflash2-Q5_K_M.gguf', bytes: 346_120_864, sha256: 'bbdcdd62218482022d58815521accdf676bd1126cc529b0fd67f78f5e63862d3' },
      { repo: 'jakeatx/Qwen4-35B-A3B-ATX-Companions-GGUF', name: 'qwen4_ple_q8_0.gguf', bytes: 21_760_490_304, sha256: '02ee2551dd0e7f93f01be55c39e1dbec06799ab22430d68838fcdad0d439567c', ple: true },
    ],
    mmproj: { repo: 'jakeatx/Qwen4-35B-A3B-ATX-Companions-GGUF', name: 'mmproj-Qwen4-35B-A3B-BF16.gguf', bytes: 902_822_368, sha256: '1beaf1fe78ba5a6adfbcf3dd58e40997562f015bb1c126253d55fd11f4d186ab' },
    needs: { vramGiB: 23, ramGiB: 16, nvidiaCc: 8.6 },
    contextByVram: [[23, 153600]],
    quality: 124,
    paramsB: 35,
    reasoning: true,
    vision: true,
    mtp: true,
    moe: { experts: 256, used: 8 },
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'high', 'xhigh'],
    evidence: { gpu: 'NVIDIA GeForce RTX 3090', tps4k: 305, tps100k: 305, note: 'chiffres de l’auteur : llamAmpere v0.8.2.2, KV sjkvarn4, table n-gram 8 bits, 100k : code + agentique 305 tok/s, mélange 343 ; préremplissage ~5 900 tok/s' },
  },
  {
    // LFM3 1.7B de Liquid AI, point de contrôle QAD (distillé pour retrouver en Q4_0 la justesse du
    // BF16), servi par notre moteur écrit de zéro (burnoutIA/moteurs, lfm3/, installLfm3). Décodage
    // +24 à +44 % sur llama.cpp : R9700 ~395 tok/s (279), 3090 514 (366). Validé contre llama.cpp :
    // 195 à 200 premiers choix identiques sur 200, les écarts sur des quasi-égalités.
    // Le gabarit et le tokenizer viennent du dépôt du modèle (commit 1da06be) ; le gabarit est hors
    // LFS, son empreinte relevée à ce commit.
    id: 'lfm3-1-7b-qad-lfm3',
    name: 'LFM3 1.7B QAD',
    variant: 'Q4_0 · moteur sur mesure',
    tagline: 'Le petit hybride convolution/attention de Liquid AI, en Q4_0 distillé, servi par le moteur sur mesure de Harn (RTX série 30 et plus, Radeon RDNA4) : 131k de contexte, ~395 tok/s sur une R9700, ~514 sur une 3090.',
    engine: 'lfm3',
    repo: 'LiquidAI/LFM3-1.7B-GGUF',
    files: [
      { name: 'LFM3-1.7B-QAD-Q4_0.gguf', bytes: 1_049_615_680, sha256: '43a7d09a0e9cba91b63eb7052488b9564569bddfd65754d2e426465e572a7452' },
      { name: 'tokenizer.json', repo: 'LiquidAI/LFM3-1.7B', bytes: 17_908_635, sha256: '7e226e34bface23ccf6e495d157bf77186c1c30a7659880e1a8994db528c3701' },
      { name: 'chat_template.jinja', repo: 'LiquidAI/LFM3-1.7B', bytes: 12_129, sha256: 'f45005c50cd2a97329722bf3a2dee9f16c04cdf825a589b280fb7e99e6827818' },
    ],
    // 131k : 5,8 Gio sur la carte (poids 1 Go, copie fp16 pour le préremplissage 3 Go, KV f16).
    needs: { vramGiB: 8, ramGiB: 8 },
    contextByVram: [[8, 131072]],
    // Banc d'intelligence Harn : 80 sur une R9700, 72 sur une 3090 (le même GGUF sous llama.cpp : 76 et 69).
    quality: 80,
    paramsB: 1.7,
    reasoning: true,
    vision: false,
    moe: null,
    // generation_config.json de LiquidAI pour le QAD.
    sampling: { temperature: 0.1, top_p: 1, top_k: 50, min_p: 0, repeat_penalty: 1.1 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'AMD Radeon AI PRO R9700', tps4k: 370, note: 'lfm3-engine HIP ebce16b, KV f16, glouton : ~395 tok/s en contexte court, 370 après 4,4k, 308 après 18k (llama.cpp Vulkan : 279 / 260 / 249)' },
  },
  {
    // La pile gagnante du Fast Gemma Challenge (gemma-slayer, installGemmaChallenge), servie telle
    // quelle pour comparer la carte à l'A10G du challenge. Taillée pour sa métrique : 5 couches
    // retirées, lm_head réduit à 12k tokens choisis sur des prompts anglais, fenêtre glissante 188.
    // En génération libre le français déraille (mots inventés, boucles) : un banc, pas un assistant.
    id: 'gemma-4-e4b-challenge',
    name: 'Gemma 4 E4B',
    variant: 'Fast Gemma Challenge · vLLM',
    tagline: 'La pile gagnante du Fast Gemma Challenge (511 tok/s vérifiés sur A10G), servie telle quelle : ~700 tok/s sur une 3090, 4k de contexte, qualité dégradée.',
    engine: 'gemma-challenge',
    challengeStack: 'submission',
    repo: 'google/gemma-4-E4B-it',
    // Les poids réduits (8,5 Go), le brouillon (0,2 Go) et l'environnement Python de vLLM (~11 Go),
    // plus le bake d'origine le temps de la réduction : le total sert au contrôle de place.
    files: [{ name: 'osoi5-12k', bytes: 29_000_000_000 }],
    needs: { vramGiB: 23, ramGiB: 16, nvidiaCc: 8.6 },
    contextByVram: [[23, 4096]],
    quality: 25,
    paramsB: 8,
    reasoning: false,
    // La soumission garde les encodeurs image et audio chargés, mais rien n'est mesuré ici avec eux.
    vision: false,
    moe: null,
    // Le challenge impose le décodage glouton ; le serveur le prend par défaut.
    sampling: { temperature: 0, top_p: 1, top_k: 0, min_p: 0 },
    evidence: { gpu: 'RTX 3090', tps4k: 702, note: 'banc du challenge (128 prompts publics, 512 tokens, une requête à la fois) : 693 / 708 / 706 tok/s, PPL 2,3932 (A10G : ~507, PPL 2,3930)' },
  },
  {
    // Le meilleur du challenge sans sa casse : la boucle MTP K=7 en un seul graphe CUDA, le split-KV
    // en vérification et l'échauffement de la soumission gemma-slayer, sur le checkpoint QAT W4A16
    // officiel complet (42 couches, vocabulaire entier) et le brouillon de Google, à 131k.
    // 3090, réponses en français : 283 tok/s en glouton, 235 en échantillonnage (vLLM seul : 266 et
    // 211), PPL 2,005 contre 2,032 pour vLLM seul. Outils, vision et flux vérifiés.
    id: 'gemma-4-e4b-qat-vllm',
    name: 'Gemma 4 E4B',
    variant: 'QAT W4A16 · MTP · vLLM',
    tagline: 'Le petit Gemma 4 officiel avec les accélérations sans perte du Fast Gemma Challenge : 131k de contexte, ~280 tok/s en français.',
    engine: 'gemma-challenge',
    challengeStack: 'qat',
    repo: 'google/gemma-4-E4B-it-qat-w4a16-ct',
    // Les poids (11,5 Go), le brouillon (0,2 Go) et l'environnement Python de vLLM (~11 Go), partagé
    // avec la fiche du challenge : le total sert au contrôle de place sur le disque.
    files: [{ name: 'qat-w4a16', bytes: 23_000_000_000 }],
    needs: { vramGiB: 23, ramGiB: 16, nvidiaCc: 8.6 },
    contextByVram: [[23, 131072]],
    // Banc d'intelligence Harn sur la 3090 : 85 (Qwen3.8-27B : 100).
    quality: 85,
    paramsB: 8,
    reasoning: false,
    vision: true,
    moe: null,
    // Le generation_config.json de Google, que le serveur applique.
    sampling: { temperature: 1, top_p: 0.95, top_k: 64, min_p: 0 },
    evidence: { gpu: 'RTX 3090', tps4k: 298, tps128k: 129, note: 'banc Harn 298 tok/s (code 436, texte 227), 252 à 34k ; 129 tok/s après 92k de prompt (lu à 3 284 tok/s) ; intelligence 85' },
  },
  {
    id: 'qwen3-6-35b-a3b-mtp-gguf-ud-iq4-nl',
    name: 'Qwen3.6-35B-A3B',
    variant: 'UD-IQ4_NL · MTP · MoE',
    tagline: 'Le MoE 35B de Qwen (3B actifs) : moins fin que les 27B, mais près de 190 tok/s sur une 3090.',
    engine: 'llama',
    repo: 'unsloth/Qwen3.6-35B-A3B-MTP-GGUF',
    files: [{ name: 'Qwen3.6-35B-A3B-UD-IQ4_NL.gguf', bytes: 18_536_192_288 }],
    kvBytesPerToken: { f16: 22_528, q8_0: 11_968, q4_0: 6_336 },
    needs: { vramGiB: 0, ramGiB: 17 },
    fullGpuVramGiB: 21.1,
    contextByVram: [[0, 32768]],
    quality: 76,
    paramsB: 35,
    reasoning: true,
    vision: false,
    mtp: true,
    moe: { experts: 256, used: 8 },
    sampling: { temperature: 1, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5, repeat_penalty: 1 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'RTX 3090', tps150k: 189.1, note: 'banc Harn : 150k · KV f16 · MTP2, intelligence 76' },
  },
  {
    id: 'ornith-1-5-9b-gguf-q8-0',
    name: 'Ornith-1.5-9B',
    variant: 'Q8_0 · MTP',
    tagline: 'Un 9B étonnamment juste pour sa taille : rapide, léger, 150k de contexte sur une carte de 16 Go.',
    engine: 'llama',
    repo: 'ornith-ai/Ornith-1.5-9B-GGUF',
    files: [{ name: 'Ornith-1.5-9B-Q8_0.gguf', bytes: 9_786_060_384 }],
    kvBytesPerToken: { f16: 36_864, q8_0: 19_584, q4_0: 10_368 },
    needs: { vramGiB: 0, ramGiB: 13 },
    fullGpuVramGiB: 12.9,
    contextByVram: [[0, 32768]],
    quality: 87,
    paramsB: 9,
    reasoning: true,
    vision: false,
    mtp: true,
    moe: null,
    sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 },
    reasoningLevels: ['low', 'medium', 'xhigh'],
    evidence: { gpu: 'RTX 3090', tps150k: 133.1, note: 'banc Harn : 150k · KV f16 · MTP4, intelligence 87' },
  },
];

export const modelById = (id) => MODELS.find((model) => model.id === id);
export const downloadUrl = (repo, file) => `${HF}/${repo}/resolve/main/${encodeURIComponent(file)}?download=true`;

// L'empreinte SHA-256 qu'Hugging Face publie pour chaque gros fichier : l'en-tête x-linked-etag
// de /resolve (sans suivre la redirection vers le CDN), sinon l'arbre du dépôt (lfs.oid).
const SHA256 = /^[0-9a-f]{64}$/i;
export async function hfSha256(repo, file) {
  const head = await fetch(downloadUrl(repo, file), { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'harn' } }).catch(() => null);
  const linked = head?.headers.get('x-linked-etag')?.replace(/^W\//, '').replaceAll('"', '') ?? '';
  if (SHA256.test(linked)) return linked.toLowerCase();
  const dir = file.includes('/') ? `/${file.slice(0, file.lastIndexOf('/'))}` : '';
  const tree = await fetch(`${HF}/api/models/${repo}/tree/main${dir}`, { headers: { 'User-Agent': 'harn' } }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const oid = tree.find?.((entry) => entry.path === file)?.lfs?.oid ?? '';
  return SHA256.test(oid) ? oid.toLowerCase() : null;
}
// Strata (Flash-Next et Inkling), HyperQwen, Radiance, la pile du Gemma Challenge et les moteurs sur mesure (ink2, lfm3) se lancent par leurs
// propres scripts, avec leurs propres réglages : ni recette llama-server, ni repli sur moins de contexte au chargement.
export const ownLauncher = (model) => ['strata', 'hyperqwen', 'radiance', 'gemma-challenge', 'ink2', 'lfm3', 'strata-inkling', 'radiance-native', 'paiton'].includes(model.engine);
export const totalBytes = (model) => model.files.reduce((sum, file) => sum + file.bytes, 0) + (model.mmproj?.bytes ?? 0);

export function contextFor(model, vramGiB) {
  let context = model.contextByVram[0][1];
  for (const [threshold, value] of model.contextByVram) if (vramGiB >= threshold) context = value;
  return context;
}

// Deux modèles au même nom (« Qwen3.8-27B · Q4_K_M ») : on affiche ce qui les distingue, dans
// l'ordre l'auteur du dépôt, puis les particularités (DFlash, vision, MTP) ; un numéro en dernier
// recours. Le premier arrivé garde son nom tel quel quand rien d'autre ne le distingue.
export function distinctionOf(model) {
  const key = (m) => `${m.name} · ${m.variant}`.toLowerCase();
  const twins = MODELS.filter((m) => key(m) === key(model));
  if (twins.length < 2) return null;
  const author = (m) => m.repo?.split('/')[0] ?? '';
  const traits = (m) => [m.dflash && 'DFlash', m.vision && 'vision', m.mtp && !/MTP/i.test(m.variant) && 'MTP'].filter(Boolean);
  const shared = traits(twins[0]).filter((t) => twins.every((m) => traits(m).includes(t)));
  const authorsDiffer = new Set(twins.map(author)).size > 1;
  const label = (m) => [authorsDiffer && author(m), ...traits(m).filter((t) => !shared.includes(t))].filter(Boolean).join(' · ');
  const mine = label(model);
  const same = twins.filter((m) => label(m) === mine);
  const rank = same.indexOf(model) + 1;
  return [mine, rank > 1 && String(rank)].filter(Boolean).join(' · ') || null;
}

export const variantOf = (model) => { const d = distinctionOf(model); return d ? `${model.variant} · ${d}` : model.variant; };
export const displayName = (model) => `${model.name} · ${variantOf(model)}`;
