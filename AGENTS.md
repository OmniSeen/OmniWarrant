# OmniWarrant guidance

OmniWarrant is derived from OpenHack v2.1.1 (AGPL-3.0-only). See `NOTICE.md` and `ORIGINE.md` for the provenance, and `DECISIONS.md` for the owner's product decisions.

## Scope

This repository contains the local Bun/TypeScript CLI, its React/Vite dashboard, and two harnesses. The dashboard binds to loopback and stores scans, pentests, findings, settings, and credentials under the user's `.omniwarrant` directory.

## Layout

- `src/harnesses/code-scanning/`: the source-scanning harness (TypeScript). Keep source scanning here. It reads code and never runs it: the proof of concept it writes for a confirmed finding is text for the user to run themselves; nothing may claim it was run.
- `src/harnesses/pentest/`: the pentest harness. `engine/` is the Python engine (its own `pyproject.toml`, tests, and Dockerfiles). The engine runs in its own container (`docker/runner.Dockerfile`), so users need Docker but no Python; the TypeScript files beside it find Docker, pull or build the images (`images.ts`), run the engine (`runner.ts`), and store engagements, runs, and triage (`pentests.ts`).
- `src/core/`: app services shared by both harnesses (workspace, chats, credentials, file storage).
- `src/providers/`, `src/server/`, `src/cli/`, `src/shared/`: model providers, the loopback API, the CLI, and contracts shared with `web/`.
- `tests/` mirrors `src/`; the Python engine's tests live in `src/harnesses/pentest/engine/tests/`.

Product rules:

- No account requirement and no deployment secrets. Pentests run only against targets the user confirms they are authorized to test; keep that confirmation required.
- Testing tools in the sandbox: the owner authorised Nuclei, and other useful testing tools, to run during a pentest (2026-12-26). The sandbox has sqlmap, ffuf, jwt_tool, nuclei, katana, dalfox, and nmap (only through the harness's `port_scan` tool). A tool added to it goes through the egress proxy, carries the marker, keeps the pace, has telemetry, update checks and out-of-band callback services off, and refuses its changing options in the non-destructive mode (its wrapper, `engine/docker/scanners.py`, and `guardrails.refuse_damage`); one that cannot do all of that is left out, except as the safeguards below allow for nmap. What a tool reports is a lead to verify, never a finding by itself. Results already produced elsewhere by nmap, httpx, ffuf or nuclei may be IMPORTED as unverified leads (never as findings).
- No automatic remediation.

## Outbound connections and hosted services

OmniWarrant has no servers of its own, needs no account and never phones home.

- What may leave the machine, and only because the user set it up: requests to the model provider the user chose (source excerpts for scans; target data for pentests, named on the consent screen), requests to the targets in scope through the egress proxy, downloads of packages or sandbox images the user asks for; and, only once the user asks for a temporary callback address, the confirmed download of cloudflared and the tunnel it opens during a consented run (DECISIONS.md, 18).
- There is NO telemetry, NO usage event, NO automatic update check, NO hosted mailbox and NO hosted account. The OpenHack code for those services was removed (see `ORIGINE.md`).
- Every address that points outside this repository (release repository, release signing keys, image registry, documentation and source links) is in `src/shared/identity.ts`, empty until the owner supplies it. An empty value switches its feature off: no repository or no key means the updater never contacts anyone, no registry means the sandbox images are built locally. The update check is opt-in (`updateCheck`, off by default). `tests/identity.test.ts` fails if an OpenHack address or its release key comes back.
- Any new outbound feature (notifications, webhooks, a fallback model provider, a release channel) must be opt-in and off by default; listed on the Privacy screen with exactly what it sends; recorded in the local outbound-call log; covered by a test that fails if it is on by default; unable to block local work; and it never carries source code, findings, secrets or keys unless the user chose that destination for that data. Exceptions, asked for by the owner on 2026-12-26 and no others: vulnerability lookups and web search are on until the person switches them off, and so is the callback receiver for lab targets, which listens on this computer only and is used only in a consented run (DECISIONS.md, 15 and 17).
- Releases are signed with a key that never belongs in this repository. Until the owner supplies the public key, the installer and any update command refuse unsigned archives.
- Tests use fakes. Automated tests must not call any real network service, paid model API or container engine.

## Pentest safeguards

These exist so a pentest is only run with permission and so a target's owner can recognise and block it. Do not remove, weaken, bypass or make optional any of them, and do not add a setting, flag, environment variable or code path that turns one off. A change that touches one must keep it at least as strict. If a task seems to need one relaxed, stop and ask the owner.

- **Authorization confirmation.** An engagement cannot be saved or run without `authorization.confirmed: true` (`src/shared/pentest.ts`), and the engine refuses to start without it and a named authorizer (`engine/src/ph4/engagement.py`).
- **Consent screens.** The dashboard states the conditions in red where consent is given and asks again when the target or scope changes (`NewPentest.tsx`, `PentestForm.tsx`). Every way of starting or resuming a run from the dashboard goes through the second ask, `PentestConsentDialog` (`web/src/pages/pentests/PentestConsent.tsx`): its box starts unticked each time and the run starts only from it. A new way to start or resume a run must go through it too. The Assistant's pentest actions stay behind their approval cards (`confirmedTools` in `src/core/chat-tools.ts`) and, to start or resume a run, behind the same consent dialog. An AI app connected by MCP (`src/core/external-access.ts`) gets those same tools and cards, and can never answer one. A tool added to the Assistant that changes something goes in `confirmedTools`; one that starts or resumes testing also goes in the consent list (`src/core/chat-consent.ts`). No tool takes a secret or switches `mcpAccess`.
- **Traffic marker.** Every request a pentest sends carries `X-OmniWarrant-Engagement: <engagement id>` (`engine/src/ph4/marker.py`; one approved exception, port scan probes, below). The egress proxy sets it on plain HTTP and replaces any value the tester set (`engine/docker/egress_proxy.py`); the sandbox's curl, Python, ffuf and browser send it inside HTTPS. Keep the header name, keep it on every client the sandbox has, and give any tool added to the sandbox image the same marking.
- **Scope and pacing.** The sandbox's only exit is the proxy, which refuses hosts outside the engagement's scope, refuses internal addresses a name later resolves to, and paces requests. Bare wildcard scopes are rejected.
- **Non-destructive default.** `rules.destructive` is false unless the owner sets it, and the shell guard (`guardrails.refuse_damage`) applies to every caller. Two exceptions, approved by the owner on 2026-12-26, and no other: the benchmark's pentests of the throwaway challenges it starts itself (`bench/run.ts`), and New pentest's box starting ticked when the only target is a local lab picked from the practice list (`destructive-choice.ts`). The permission never follows a pentest to another target or scope by itself.
- **The record.** Who confirmed authorization, the scope and the engagement id are stored with every run.
- **Autonomous runs never wait for a human.** Where an approval would be asked during an autonomous run, the answer is a refusal, recorded in the run.
- **Port scans.** One exception to the traffic marker, approved by the owner on 2026-12-26 on these terms and no others. The harness's `port_scan` tool (`engine/src/ph4/port_scan.py`) may send nmap's TCP port probes, which cannot carry the header. Before each scan a request carrying `X-OmniWarrant-Engagement` is sent to the target's in-scope web origin through the proxy; if it cannot be delivered, there is no scan. Scope and pacing stay enforced by the proxy, which stays the only exit: a connect scan only (`-sT -Pn`) through the proxy (proxychains), no raw packets, no UDP, no OS detection, and no new network capability or route for the sandbox. Intrusive, dos, exploit and brute NSE scripts are refused in non-destructive mode by the shell guard (the tool itself runs no script and no version detection). The scan is written in the run record. Only the harness can run nmap (a user of its own in the agent image); the tester's commands cannot.

Tests cover each of these (`engine/tests/test_marker.py`, `test_guardrails.py`, the engagement and proxy tests). Do not delete or loosen those tests to make a change pass.

## CLI and UI contract

- `omniwarrant` opens the local dashboard, starting it in the background when needed.
- `omniwarrant scan` scans the current directory. Explicit commands and provider shortcuts are supported; maintain command-specific help.
- Use the shared Base UI controls and existing app styles. Icons come from one module, `web/src/components/icons.tsx`, built on Lucide (ISC). Do not add Nucleo icons (they were removed) and do not add any other icon library.
- A page, tab or card with no data to show uses the shared `EmptyState` (`web/src/components/EmptyState.tsx`, also exported from `ui.tsx`), never a bare paragraph: an icon of the page's subject, a short title, one sentence saying what to do next, the main action as a button or link and, when a terminal command does the job, `command` (shown with a Copy button, never run). Commands come from `EMPTY_COMMANDS` in `web/src/empty-state.ts`; `emptyCommand` refuses anything but a single `omniwarrant` line and any `pentest` command that starts or resumes a run, which only the consent dialog does. Use `compact` inside a tab or a card. A filter that matches nothing keeps a one-line note. A new page ships with its empty state; `tests/web/empty-state.test.ts` lists the screens that must use it.
- Interface text is English by default and goes through the translation helper (`t()` in `web/src/i18n`; French is supported); never hard-code new user-facing strings in components. The French parity check (`bun run i18n`) runs inside the tests and fails on a sentence without a translation, but it cannot see an English string written in a component without `t()`.
- Preserve explicit user models and saved scan configuration when resuming.

## Validation

Use Bun. Run `bun install --frozen-lockfile`, `bun run check`, and `bun run test:package` before shipping. For the pentest engine, also run `PYTHONPATH=src python -m pytest` in `src/harnesses/pentest/engine` (Python 3.11+, `pip install -e ".[test]"`). Automated tests must not call paid model APIs or start containers. Keep credentials, local scan data, build outputs, and `node_modules` out of commits. Never log credential values or raw provider errors that may contain source or secrets.

The Bun tests run in CI on Ubuntu, macOS and Windows. On Windows a test either passes or is skipped for one named cause: `tests/platform.ts` (`needsPosix`, `needsSymlink`, `needsCli`, `expectMode`) for the Bun tests, `engine/tests/portability.py` (`needs_posix`, `needs_symlink`) for the engine's. Windows has no POSIX file modes, `/bin/sh` scripts, process groups or `O_NOFOLLOW`, and an account may create symbolic links only as an administrator or with Developer Mode on. A new test must run on Windows or use one of these helpers; never skip a whole test for a single assertion, and never write `if (windows) return`. The engine itself runs in a Linux container, so a Windows machine needs Docker Desktop to pentest and no Python; for the engine's Linux-only paths, use WSL 2 (see the engine's README).
