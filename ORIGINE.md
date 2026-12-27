# Origine du projet

OmniWarrant est un projet dérivé d'OpenHack. Ce fichier garde la trace exacte du point de départ, des références d'ingénierie et de ce qui reste à faire avant toute publication.

## Point de départ : OpenHack

| | |
|---|---|
| Projet | OpenHack, https://github.com/openhackai/OpenHack |
| Version | v2.1.1 |
| Commit | `886bff26e9b5b6ef49705d16b48f4e1a0ed98a5f` (2026-12-18) |
| Arbre git | `85463bc7c156f1aa2c5c7deaacef0b0c0f2ed245` |
| Licence | AGPL-3.0-only |
| Fichiers | 292 |

Le premier commit de ce dépôt est un import sans aucune modification : son arbre git est identique à celui du tag v2.1.1. Pour voir tout ce qui a changé depuis :

```sh
git diff $(git rev-list --max-parents=0 HEAD) HEAD
```

## Références d'ingénierie (hors de ce dépôt, en lecture seule)

Ces projets servent de catalogue de mécanismes à porter. Aucun de leurs fichiers n'est copié ici pour l'instant.

| Projet | Version | Commit | Licence |
|---|---|---|---|
| ARTEX, https://github.com/BaaRai/ARTEX | v0.7.2 | `1418228fc374b9df6bcb2fa1dded695571bf7ceb` | AGPL-3.0 |
| Norma, https://github.com/BaaRai/Norma (fork d'Autumn-27/Norma) | v0.4.14 | `d582d87d153a9d64ce5a810997317730b1f49561` | Apache-2.0 |

Norma est la bibliothèque d'agent sur laquelle ARTEX est construit. Son code n'est pas dans le dépôt d'ARTEX : c'est une dépendance séparée, que le `go.mod` d'ARTEX redirige (`replace`) vers BaaRai/Norma v0.4.14.

Règle : tout code, texte ou compétence repris de l'un de ces projets est ajouté à `NOTICE.md` avec son origine, sa version et sa licence, dans le même commit.

## Ce qui a été fait avant la mise en ligne

- Le code, les variables, l'en-tête de trafic et le dossier de données portent le nom OmniWarrant.
- Les services d'OpenHack sont retirés : mises à jour, télémétrie, compte et boîte mail hébergés, installateur en ligne, page « Pro ».
- Sa marque et ses visuels sont retirés, ainsi que les icônes Nucleo (remplacées par Lucide).
- `README.md` et `AGENTS.md` sont réécrits, et les fins de ligne sont fixées par `.gitattributes`.

Reste à faire avant une première version publiée : créer la clé de signature, choisir le registre des images, remplir `src/shared/identity.ts` et relire `scripts/macos/` (voir `docs/RELEASING.md`).
