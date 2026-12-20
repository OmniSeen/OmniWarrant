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

## À faire avant toute publication

Dans l'état actuel, ce dépôt est une copie d'OpenHack : il en garde le nom, les adresses et les services. Avant de le rendre public ou de le compiler pour d'autres :

1. **Renommer le code en OmniWarrant.** Environ 740 occurrences de « openhack » (casse ignorée) dans 130 fichiers : variables `OPENHACK_*` (79), en-tête `X-OpenHack-Engagement` (36), dossier de données `~/.openhack` (61), adresses `openhack.com` (33) et `openhackai` (13) ; ces catégories se recoupent. Plus les fichiers `bin/openhack`, `docs/assets/openhack-v2-demo.gif` et `web/src/components/OpenHackAccount.tsx`.
2. **Couper les liens avec les services d'OpenHack.**
   - `src/core/updates.ts` : interroge les versions publiées de `openhackai/OpenHack`, n'accepte que des archives signées avec la clé publique d'OpenHack (`RELEASE_KEYS`) et remplacerait l'exécutable installé.
   - `src/core/telemetry.ts` : envoie un événement à l'installation et à chaque mise à jour vers `telemetry.openhack.com`.
   - `src/core/account.ts` et `web/src/components/OpenHackAccount.tsx` : compte et boîte mail jetable hébergés par OpenHack.
   - `install.sh` et `deploy/installer/` : installateur et son service Cloudflare.
   - `.github/workflows/macos-signed.yml`, `standalone.yml`, `pentest-images.yml`, `scripts/macos/` et `scripts/sign-release.ts` : publication, signature et images, à neutraliser.
   - Status: updates, telemetry, hosted account and mailbox, `install.sh`, `deploy/installer/` and the Pro page are done. Releases, signing keys, image registry and links are in `src/shared/identity.ts`, empty until the owner publishes. The workflows have been reviewed for the first release (actions pinned by commit, a release workflow that signs and publishes, a read-only token for pull requests in the images workflow, see `docs/RELEASING.md`); `scripts/macos/` still has to be reviewed.
3. **Retirer la marque et les visuels d'OpenHack** : `docs/assets/openhack-v2-demo.gif`, `web/public/pro/*.png`, la page « Pro » (`web/src/pages/ProPage.tsx`) et le texte de `README.md`.
4. **Icônes Nucleo.** `web/src/components/nucleo-icons.tsx` reprend la géométrie de la bibliothèque commerciale Nucleo UI (voir `nucleo-icons.manifest.json`). Vérifier que sa licence autorise cette redistribution, sinon remplacer par un jeu d'icônes libre. Le manifeste contient aussi un chemin local d'un développeur d'OpenHack : ne pas le republier.
5. **Réécrire `README.md` et `AGENTS.md`** pour OmniWarrant. `AGENTS.md` contient des règles propres à OpenHack (par exemple « pas d'autres moteurs d'analyse ») qui ne s'appliquent pas ici ; sa section « Pentest safeguards » est en revanche une bonne base.
6. **Fins de ligne.** Le dépôt n'a pas de `.gitattributes` : en ajouter un (`* text=auto eol=lf`) pour que les scripts shell et les Dockerfiles restent en LF sous Windows.
