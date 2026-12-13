# API musique de Harn

Harn sert ACE-Step 1.5 (onglet Musique de la vue Modèles) sur `/v1/audio/music`, avec la même clé
que le reste de `/v1`. Le serveur de musique démarre à la première demande (~25 s), garde ses
modèles chargés dix minutes après le dernier morceau, puis rend la carte au modèle de texte.

Chaque morceau est rangé dans le dossier de la musique (réglable dans l'onglet), avec un `.json` à
côté : la demande, ce que le modèle de langue a choisi (tempo, tonalité…) et la graine.

## Générer : `POST /v1/audio/music`

Corps JSON. Seul `caption` (ou `lyrics`) est exigé pour un nouveau morceau.

| Champ | Pour | Valeur |
|---|---|---|
| `model` | tout | `ace-step-1.5-xl` ou `ace-step-1.5` ; sans lui, celui par défaut |
| `task` | tout | `text2music` (défaut), `lego`, `extract`, `complete`, `repaint`, `cover` |
| `caption` | tout | description : genre, instruments, ambiance (512 caractères) |
| `lyrics` | text2music | paroles, avec `[Verse]`, `[Chorus]`… (4096 caractères) |
| `instrumental` | text2music | `true` : aucune voix |
| `bpm`, `key`, `time_signature`, `language` | text2music | sinon choisis par le modèle (`key` : `"A minor"`…) |
| `duration` | text2music | secondes, 10 à 600 |
| `seed` | tout | pour refaire le même morceau |
| `src_name` | lego, extract, complete, repaint, cover | un morceau du dossier, par son nom |
| `src_audio` | idem | ou l'audio lui-même : data URL (`data:audio/flac;base64,…`), ou base64 avec `src_format` |
| `track` | lego, extract | `drums`, `bass`, `synth`, `keyboard`, `guitar`, `percussion`, `strings`, `fx`, `brass`, `woodwinds`, `vocals`, `backing_vocals` |
| `tracks` | complete | liste des mêmes |
| `repaint_start`, `repaint_end` | repaint, lego | secondes (`-1` : jusqu'à la fin) |
| `cover_strength` | cover | 0 à 1 : fidélité à la structure d'origine |
| `format` | tout | `flac` (défaut), `mp3`, `wav`, `opus` |
| `return_audio` | tout | `false` : pas d'audio dans la réponse, seulement son `url` |

Les tâches :

- `text2music` : un morceau complet à partir du texte (modèle turbo, 8 étapes).
- `lego` : **une piste d'un instrument, accordée à ce qui existe déjà** (tempo, tonalité, structure).
  Elle sort seule, à mélanger avec le morceau de départ. Modèle de base, 50 étapes.
- `extract` : isoler une piste d'un mélange.
- `complete` : compléter un morceau avec les instruments donnés.
- `repaint` : refaire un passage (`repaint_start` à `repaint_end`), le reste inchangé.
- `cover` : le même morceau dans un autre style.

Réponse :

```json
{
  "name": "20261213-183512-lego-bass-2040533733.flac",
  "model": "ace-step-1.5-xl", "task": "lego", "seconds": 8.6, "seed": 2040533733,
  "metas": { "bpm": 124, "key": "A major", "time_signature": "4", "duration": 30, "language": null, "caption": null },
  "request": { "…": "la demande, telle que comprise" },
  "mime": "audio/flac",
  "url": "/v1/audio/music/files/20261213-183512-lego-bass-2040533733.flac",
  "audio_b64": "…"
}
```

## Les morceaux déjà faits

- `GET /v1/audio/music?limit=30` : les derniers, du plus récent au plus ancien (le contenu de leurs `.json`).
- `GET /v1/audio/music/files/<nom>` : le fichier audio.

## Exemple : une basse sur un morceau

```bash
curl -s http://127.0.0.1:4747/v1/audio/music -H "Authorization: Bearer $HARN_KEY" -H 'content-type: application/json' \
  -d '{"caption":"french house, filtered disco sample, four on the floor, no bass","instrumental":true,"bpm":124,"duration":30,"return_audio":false}'
# → "name": "20261213-…-text2music-42.flac"
curl -s http://127.0.0.1:4747/v1/audio/music -H "Authorization: Bearer $HARN_KEY" -H 'content-type: application/json' \
  -d '{"task":"lego","track":"bass","caption":"funky slap bass","src_name":"20261213-…-text2music-42.flac","return_audio":false}'
```
