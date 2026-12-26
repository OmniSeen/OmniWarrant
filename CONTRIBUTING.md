# Contributing to OmniWarrant

OmniWarrant is a local tool that tests only what its user is authorized to test. A contribution is welcome when it keeps that promise. Read these first:

- `AGENTS.md`: the rules the code must follow.
- `DECISIONS.md`: the owner's product decisions.
- `docs/PENTEST-SAFEGUARDS.md`: the safeguards that make a pentest permitted and recognisable.

## Reporting problems

- A bug or an idea: open an issue with what you ran, what you expected and what happened. Remove credentials, private URLs and other people's data first.
- A security problem: never in a public issue. Follow `SECURITY.md`.

## Ground rules

- **Pentest safeguards stay.** Never remove, weaken, bypass or make optional the authorization confirmation, the consent screens, the traffic marker, the scope and pacing limits, the non-destructive default or the record of who authorized a run. Never add a setting, flag, environment variable or code path that turns one off. A change that touches one must keep it at least as strict, keep its tests, and be listed under Security in `CHANGELOG.md`. If your change seems to need one relaxed, stop and ask.
- **Nothing leaves the machine unless the user set it up.** No telemetry, no usage event, no automatic update check, no hosted account. A new outbound feature must be opt-in and off by default, listed on the Privacy screen with exactly what it sends, recorded in the local outbound-call log, covered by a test that fails if it is on by default, unable to block local work, and it never carries source code, findings, secrets or keys unless the user chose that destination for that data.
- **A tool in the sandbox follows the safeguards.** It goes through the egress proxy, carries the marker, keeps the pace, has telemetry, update checks and callback services off, and refuses its changing options in the non-destructive mode, or it is left out (the one approved exception is in `AGENTS.md`: nmap's port probes). What a tool reports, imported or run, is a lead to verify, never a finding.
- **No automatic remediation.** Scans and pentests report; they do not change the user's code.
- **No secrets in the repository.** Never commit credentials, keys, tokens, local scan data, build output or `node_modules`, and never log a credential value.
- **Actions are pinned.** Every `uses:` in `.github/workflows/` names a full commit, with its release in a comment (`# v4.4.0`), and no workflow that a pull request starts can write. `tests/release-workflow.test.ts` fails otherwise, and Dependabot proposes the updates. `docs/RELEASING.md` says how to pin one.
- **Tests use fakes.** An automated test must not call a real network service, a paid model API or a container engine.
- **Interface.** Use the shared Base UI controls and the existing styles. Icons come from one module (`web/src/components/icons.tsx`, built on Lucide), so add no Nucleo icon and no other icon library. Interface text is English, and goes through the translation helper (`t()`).
- **License and provenance.** OmniWarrant is AGPL-3.0-only. Code or text taken from another project is listed in `NOTICE.md` with its origin, version and license, in the same commit that adds it.
- **Language.** Code, comments, tests, documentation and commit messages are in English.

## Getting set up

Install the Bun version pinned in `.bun-version`, then:

```sh
bun install --frozen-lockfile
bun run dev
```

To see and photograph the screens without a model provider, a scan or a target, run `bun run dev:demo` instead. It serves made-up data from `src/demo/` with a permanent "Demonstration" banner, reads nothing from your data folder, and refuses every change, start and download. The flag `--demo` on `scripts/dev.ts` is the only way to turn it on: no setting or environment variable does, and the dashboard `omniwarrant` starts never can.

Pentests need Docker. The engine's own tests need Python 3.11 or later:

```sh
cd src/harnesses/pentest/engine
python -m venv .venv
.venv/bin/pip install -e ".[test]"
```

`docs/TESTING.md` has the details, including what to expect on Windows.

## Before you open a pull request

```sh
bun run check          # types, tests, production build
bun run test:package   # the packed CLI and its dashboard
cd src/harnesses/pentest/engine && PYTHONPATH=src python -m pytest
```

`bun run verify` runs all of these, plus the lint step CI has, and ends with a summary of what failed (see `docs/TESTING.md`). To have your staged files linted on every commit, run `git config core.hooksPath scripts/git-hooks` once; the hook is optional and changes none of your files.

A change must not add a failing test compared with the branch you started from, run on the same machine. If you touched the pentest harness, the shell guard, the proxy, the consent screens or the authorization checks, also run the safeguard tests listed in `docs/PENTEST-SAFEGUARDS.md`.

## Pull requests

- One coherent change per pull request. Say in the description what other pull requests it depends on.
- Fill in the template: what, why, tests, behavior change, safeguards.
- Add a line to `CHANGELOG.md` under `[Unreleased]`, and under Security when a safeguard is involved.
- Keep `docs/` true. If you move, rename or delete a file, a test or a function that a document cites, update the document. `tests/docs.test.ts` fails when a cited file or name has gone.
- Commit messages are short and in the imperative: `Add ...`, `Fix ...`.
- Describe what you tested. A pull request with no description will be sent back.

## Documentation map

- `README.md`: what OmniWarrant is, where it comes from, how to run it, and a link to every other document.
- `docs/ARCHITECTURE.md`: how the parts fit together and where they live.
- `docs/PENTEST-SAFEGUARDS.md`: each safeguard, the files that enforce it and the tests that cover it.
- `docs/SANDBOX.md`: the pentest sandbox, its network and its limits.
- `docs/TESTING.md`: how to run and write tests.
- `docs/RELEASING.md`: how a release is built, signed and published, and how to check one.
- `NOTICE.md`, `ORIGINE.md`: provenance of the code.
