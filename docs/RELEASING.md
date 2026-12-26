# Releasing

How a release of OmniWarrant is built, signed and published, what the owner sets up once, how to check a release you downloaded, and how the workflows keep their actions pinned. Paths are relative to the repository root. `tests/docs.test.ts` checks that every path written as a code span here exists.

OmniWarrant has no servers of its own, so a release is a GitHub release in the repository named by `RELEASE_REPOSITORY` in `src/shared/identity.ts`. Until the owner fills that in and adds a signing key, nothing can be released, and a copy of OmniWarrant never looks for updates. This is on purpose: see `DECISIONS.md`.

## What a release contains

For a release `x.y.z`, published under the tag `vx.y.z`:

| File | What it is |
|---|---|
| `omniwarrant-<version>-<platform>.tar.gz` | The executable and its licenses, for macOS and Linux (arm64 and x64). |
| `omniwarrant-<version>-<platform>.zip` | The same for Windows (arm64 and x64). |
| the same names ending in `.sha256` | The SHA-256 of that archive, written when it was built. |
| the same names ending in `.sig` | An Ed25519 signature of the archive's name and SHA-256, made with the release key. The updater refuses an archive without a valid one. |
| `SHA256SUMS` | The SHA-256 of every other file of the release, in the format `sha256sum -c` reads. |
| `omniwarrant-<version>.cdx.json` | The component list (SBOM) in the CycloneDX format. |

The release notes are the section of `CHANGELOG.md` for that version. Every archive, `SHA256SUMS` and the component list also carry a provenance attestation made by GitHub: a statement, signed by GitHub, of which workflow run, on which commit, produced the file.

## Setting it up once (the owner)

None of this can be done from the repository, and none of it puts a secret in the repository.

1. **Make the key pair**, outside the repository: `bun run release:key <private-key-file>` (`scripts/release-key.ts`). It writes the private key to the file you name and prints the public key and its fingerprint. Keep a backup of the private key somewhere safe: without it no release can be signed.
2. **Put the public key in `src/shared/identity.ts`** (`RELEASE_KEYS`), and the repository in `RELEASE_REPOSITORY`. Write the same two values near the top of `install.sh` (`release_repository`, `release_keys`) and of `install.ps1` (`$ReleaseRepository`, `$ReleaseKeys`): `tests/identity.test.ts` and `tests/installer-windows.test.ts` fail while they differ. Publish the fingerprint where people can compare it. Every copy of OmniWarrant built from then on trusts that key.
3. **Create the environment.** In the repository's settings, create an environment named `release`. Add yourself, and anyone else who may approve a release, as required reviewers. Under deployment branches and tags, allow only tags named `v*`.
4. **Add the key as a secret of that environment** (not a repository secret): a secret named `OMNIWARRANT_RELEASE_KEY` whose value is the text of the private key file. With the GitHub command line: `gh secret set OMNIWARRANT_RELEASE_KEY --env release < <private-key-file>`. A repository secret would be readable by every workflow; an environment secret is readable only by a job that names the environment and that the reviewers have approved.
5. **Protect the tags and the branch.** A ruleset that lets only maintainers create `v*` tags and forbids deleting or moving them, and a protected `main` that requires the checks named in `.github/workflows/tests.yml`.
6. Turn on two-factor authentication for every account that can approve a release or change the environment.

## Cutting a release

1. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [x.y.z] - YYYY-MM-DD` and start a new empty `## [Unreleased]` above it. That section is the release notes.
2. Set `version` in `package.json` to `x.y.z`, and the default version near the top of `install.sh` and `install.ps1` (`tests/installer-windows.test.ts` fails if they differ). The archives are named after it, and the updater looks for files named after the tag, so the two must agree.
3. Run `bun run release:check vx.y.z`. It lists everything that would stop the release: a tag that is not `package.json`'s version, no changelog entry, no release key, no release repository, and, when the sandbox images are published (`IMAGE_REGISTRY` in `src/shared/identity.ts`), a sandbox image with no digest in `src/harnesses/pentest/engine/image-digests.json`. Fix what it lists. For the digests, take the `image-digests` artifact of the "Pentest sandbox images" run of the commit you are releasing, run `bun scripts/image-publish.ts record <the file>` and commit the result (`docs/SANDBOX.md` has the whole order).
4. Merge that to `main`. Releases are cut from `main` only.
5. To rehearse, run the Release workflow by hand (Actions, Release, Run workflow, on `main`). A run started by hand makes the same first check, so steps 1 to 4 must be done first. Then it tests and builds everything and writes the component list. It never signs, attests or publishes.
6. Tag the merge commit and push the tag: `git tag vx.y.z` then `git push origin vx.y.z`.
7. The workflow starts. When it reaches the job that signs, the environment's reviewers are asked to approve it. After they do, the job signs, checks, attests and publishes. The release appears as a draft while its files upload, and is published once they are all there.

If the job fails after the draft was made, delete the draft and run the failed job again from the Actions page. Never edit a published release's files: publish a new version instead.

## What the workflow does

`.github/workflows/release.yml`, in order:

| Job | What it does | Can it write or see the key? |
|---|---|---|
| `check` | Runs `bun scripts/release.ts check`: the tag is a stable version, equal to `package.json`'s; `CHANGELOG.md` has an entry for it; `RELEASE_KEYS` holds a real Ed25519 key; `RELEASE_REPOSITORY` is this repository; when sandbox images are published, each image of these sources has a digest recorded; and the tagged commit is on `main`. | No. |
| `tests` | Runs the jobs of `.github/workflows/tests.yml` (lint, types, tests and the production build on three systems, the engine's tests, the dependency audit) on the tagged commit. | No. |
| `build` | Builds each of the six executables on a machine of its own kind, runs it with no runtime on the path, and packs it with its checksum file. | No. |
| `sbom` | Writes the component list with `bun scripts/release.ts sbom`. | No. |
| `release` | Waits for the `release` environment, downloads what the others made, signs every archive (the Windows zips too) with `bun run sign:release`, deletes the key, checks that the release is complete and every signature verifies, writes `SHA256SUMS`, attests the provenance and publishes. | Yes: the only job that does. |

How the key stays safe:

- The `release` job runs only for the push of a tag, never for a pull request and never for a run started by hand, and only after the environment's reviewers allow it.
- The key is a secret of the environment, so no other job, workflow or fork can read it. It is in the environment of one step, which writes it to a file only its owner can read, removes it from the environment, and gives the signing script the file's name. The next step deletes the file whether signing worked or not.
- Nothing before the signing step can change what is signed without being noticed: each archive has a checksum file written when it was built, and `bun scripts/release.ts verify` compares them.
- `scripts/sign-release.ts` refuses a key that is not one of the keys built into the app, so a release no copy would accept is never published.
- Dependencies are installed with the lockfile frozen and no install script. The signing script loads the repository's own code and one package (`zod`), at the version and hash `bun.lock` records.
- Every action is pinned to a commit, below.

## Checking a release you downloaded

Put the files in one folder, then:

```sh
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify omniwarrant-<version>-linux-x64.tar.gz --repo <owner>/<repository>
```

The first line catches a damaged or swapped file, but `SHA256SUMS` sits beside the files, so it cannot tell who published them. The second checks GitHub's signed statement of which workflow built the file. The Ed25519 signature is what OmniWarrant itself checks: its updater installs an archive only if the `.sig` beside it verifies under one of the keys built into the app (`src/core/updates.ts::signedByOmniWarrant`). The Windows zips are signed in the same way, and the updater and `install.ps1` check them as they check the other archives.

Inside OmniWarrant, Settings > Workspace > Updates says what the app itself knows (`web/src/pages/SettingsPage.tsx::UpdateSignature`). The signature is checked once, when `src/core/updates.ts::Updater` installs an update, and the app then keeps a note of it in `<data folder>/installed-update.json`: the version, the fingerprint of the key whose signature held, the SHA-256 of the executable it installed, and the time. The card shows "Signed version" with that key only while the running copy is that version and that executable. A copy installed any other way (the install script, a download you made), run from source, or replaced since shows "Signature check" and says OmniWarrant has no record, because nothing is checked when it starts. The note only labels what happened: an archive with a wrong or missing signature was refused before any note was written.

The component list names every package in the executables with its exact version and hash, and marks the build tools (`vite`, `typescript` and the like) as excluded because they ran on the build machine and are not in the executable. It is made from `bun.lock`, the Bun version in `.bun-version` and the font the dashboard embeds (`scripts/release/sbom.ts::cycloneDx`). It does not describe the pentest sandbox images.

## Pinned actions and Dependabot

Every `uses:` in `.github/workflows/` names a full commit, with the release it is in a comment (`# v4.4.0`): a version tag can be moved to other code, a commit cannot. `tests/release-workflow.test.ts` fails when an action is not pinned, when one action is pinned to two commits, when the checkout of a job that can write or holds a secret keeps its credentials, or when a workflow that pull requests start can write.

`.github/dependabot.yml` proposes updates every week for the actions, the npm packages (`package.json` and `bun.lock`), the desktop window's Electron (`desktop/`), the sandbox images' base images and the engine's Python package. An update is proposed only a week after its release, and a pinned action's commit and comment are moved together. Review each proposal like any other change.

To pin an action by hand, take the commit that the release tag points at in the action's own repository (`git ls-remote --tags <repository-url> <tag>`; for an annotated tag use the line ending in `^{}`) and write it with the release in a comment.

## The sandbox images workflow

`.github/workflows/pentest-images.yml` has two jobs. A pull request only builds the images, with a read-only token and no registry login. Publishing is a separate job, the only one with `packages: write`, and it runs only on `main`. Before this was split, the workflow granted write access to packages to every run, pull requests included.

The publishing job checks first that the registry in `src/shared/identity.ts` is one its token can publish to (`ghcr.io/<owner of the repository>`), and with no registry it publishes nothing. Each image it builds carries a provenance record and a component list. It then writes each image's digest to its job summary and to the `image-digests` artifact for `src/harnesses/pentest/engine/image-digests.json`, and fails when that file lacks a digest for an image of the commit, or when an image cannot be downloaded without signing in (a new package of GitHub's registry is private until its owner makes it public, which only the owner can do). The job cannot write to the repository: a person records the digests and commits them before tagging, and `bun run release:check` stops a release that lacks one. `docs/SANDBOX.md` ("Releasing the digests") has the steps in order.

## Limits

- The Windows executables are not signed with Authenticode yet. Windows SmartScreen may warn about a program that was downloaded with a browser; the signature OmniWarrant checks is its own, not Microsoft's.
- The macOS executables in a release are not signed or notarized by Apple. `.github/workflows/macos-signed.yml` does that by hand and is not part of the release workflow.
- The signing key lives in GitHub's secret storage while a release is made. Anyone who can change the workflow on `main` and approve the environment can sign. Keep the reviewers few and the protections above on.
- The workflow was written without being run: nothing here has been tried on GitHub. Rehearse it by hand (step 5 of "Cutting a release") before the first real tag.
