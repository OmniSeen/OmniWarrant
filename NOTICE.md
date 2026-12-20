# NOTICE

OmniWarrant is a derivative work of **OpenHack**.

## OpenHack

| | |
|---|---|
| Project | OpenHack, https://github.com/openhackai/OpenHack |
| Copyright | Copyright (c) 2026 OpenHack |
| Taken at | tag `v2.1.1`, commit `886bff26e9b5b6ef49705d16b48f4e1a0ed98a5f` (2026-12-18) |
| License | GNU Affero General Public License, version 3 only (AGPL-3.0-only). Full text in [LICENSE](LICENSE). |

The first commit of this repository contains OpenHack v2.1.1 unmodified: its git tree hash, `85463bc7c156f1aa2c5c7deaacef0b0c0f2ed245`, is the same as the upstream tag. Every change made afterwards is recorded in the git history.

OpenHack releases up to v2.0.0 were published under the MIT License. The code in this repository comes from v2.1.1 and is licensed under AGPL-3.0-only, as is this project as a whole.

## Third-party components

Components bundled by OpenHack keep their own licenses. They are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and under [licenses/](licenses/).

## Other sources

Material taken from another project is listed here with its origin, version and license, in the same commit that adds it. For ARTEX and Norma, the versions and commits are in [ORIGINE.md](ORIGINE.md).

| In this repository | From | License | What was taken |
|---|---|---|---|
| `.github/workflows/release.yml`, `.github/dependabot.yml` | ARTEX v0.7.2, `.github/workflows/release.yml` and `.github/dependabot.yml` | AGPL-3.0 | The shape of a release started by a tag (a dry run by hand, builds, a component list in the CycloneDX format, a checksum list, a provenance attestation, a release body from the changelog) and the weekly Dependabot entries for actions and Docker with their commit prefixes and the rule that keeps the Python base image on its line. Rewritten for Bun and for OmniWarrant's own signing; no file was copied as it was. |
| `scripts/release/changelog.ts` | ARTEX v0.7.2, `scripts/extract-changelog-section.sh` | AGPL-3.0 | The behavior of the extractor (a heading matched whole, the blank lines around a section dropped, a section of blank lines counted as empty), rewritten in TypeScript. |

## Trademarks

"OpenHack" is the name of a product of OpenHack, Inc. OmniWarrant is an independent project: it is not affiliated with, endorsed by or sponsored by OpenHack, Inc. All other product names and marks belong to their owners.
