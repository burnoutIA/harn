# API musique de Harn

Harn sert ACE-Step 1.5 (onglet Musique de la vue Modèles) sur `/v1/audio/music`, avec la même clé
que le reste de `/v1`. Le serveur de musique démarre à la première demande (~25 s), garde ses
modèles chargés dix minutes après le dernier morceau, puis rend la carte au modèle de texte.

Harn ne garde aucun morceau : il est renvoyé dans la réponse, avec ce que le modèle de langue a
choisi (tempo, tonalité…) et la graine. C'est l'application qui range la musique.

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
| `src_audio` | lego, extract, complete, repaint, cover | le morceau de départ : data URL (`data:audio/flac;base64,…`), ou base64 avec `src_format` (100 Mo au plus) |
| `track` | lego, extract | `drums`, `bass`, `synth`, `keyboard`, `guitar`, `percussion`, `strings`, `fx`, `brass`, `woodwinds`, `vocals`, `backing_vocals` |
| `tracks` | complete | liste des mêmes |
| `repaint_start`, `repaint_end` | repaint, lego | secondes (`-1` : jusqu'à la fin) |
| `cover_strength` | cover | 0 à 1 : fidélité à la structure d'origine |
| `format` | tout | `flac` (défaut), `mp3`, `wav`, `opus` |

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
  "model": "ace-step-1.5-xl", "task": "lego", "seconds": 8.6, "seed": 2040533733,
  "format": "flac", "mime": "audio/flac",
  "metas": { "bpm": null, "key": null, "time_signature": null, "duration": null, "language": null, "caption": null },
  "request": { "…": "la demande, telle que comprise (sans l'audio de départ)" },
  "audio_b64": "…"
}
```

`seconds` : le temps de génération. `metas` : ce que le modèle de langue a choisi pour un nouveau
morceau (vide pour une piste posée sur un morceau, qui reprend le sien).

## Exemple : une basse sur un morceau

```bash
curl -s http://127.0.0.1:4747/v1/audio/music -H "Authorization: Bearer $HARN_KEY" -H 'content-type: application/json' \
  -d '{"caption":"french house, filtered disco sample, four on the floor, no bass","instrumental":true,"bpm":124,"duration":30}' \
  | jq -r .audio_b64 | base64 -d > fond.flac
jq -n --arg src "data:audio/flac;base64,$(base64 -w0 fond.flac)" '{task:"lego",track:"bass",caption:"funky slap bass",src_audio:$src}' \
  | curl -s http://127.0.0.1:4747/v1/audio/music -H "Authorization: Bearer $HARN_KEY" -H 'content-type: application/json' -d @- \
  | jq -r .audio_b64 | base64 -d > basse.flac
```

La basse sort seule : l'application la mélange au morceau de départ.
