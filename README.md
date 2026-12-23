# OmniWarrant

OmniWarrant is a local AI security scanner. It reviews source code, and it pentests running web apps you are authorized to test. Pick a project or a target, connect your AI provider, and review findings in a browser dashboard or your terminal.

![OmniWarrant v2 demo showing onboarding, scanning, and reviewing findings](docs/assets/omniwarrant-v2-demo.gif)

The v2 harness maps your codebase, assigns focused source reviews, challenges candidate findings, and judges the evidence. Scan history, findings, notes, and configuration stay in your local workspace. The selected AI provider processes the source excerpts needed for each review.

## Install

OmniWarrant has not published a release yet, so there is nothing to download, nothing for `install.sh` or `install.ps1` to install (they stop before they download anything), and nothing to update to. Until it does, run OmniWarrant from a copy of the source (see [Development](#development)). The in-app updater will install only releases signed with the project's own key.

**macOS and Linux:** `install.sh` installs the release for your system into `~/.local/bin`.

**Windows:** `install.ps1` downloads the `.zip` for your processor (x64 or ARM64), checks its SHA-256 and the project's signature before it unpacks anything, installs `omniwarrant.exe` into `%LOCALAPPDATA%\Programs\OmniWarrant` and adds that folder to your user PATH (`-NoPath` leaves your PATH alone, `-InstallDir` chooses another folder, `-Version` another release). It needs no administrator rights, and it never downloads or installs Docker. Run it with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

`-ExecutionPolicy Bypass` applies to that one command and changes no setting of your computer (a script saved from a browser would otherwise be refused; `Unblock-File .\install.ps1` is the other way). Then open a new terminal and run `omniwarrant`. It was written for Windows PowerShell 5.1, the one every Windows has; the tests run it there. Pentests also need Docker Desktop, see [Docker Desktop and WSL 2 on Windows](#docker-desktop-and-wsl-2-on-windows).

`bun run build:standalone` builds a standalone executable that includes the Bun runtime, dashboard assets and the pentest engine. It requires no separate Bun, Node.js, Python, or package installation; pentests also need Docker (see [Pentests](#pentests)). Linux builds target glibc systems; Alpine/musl is not supported.

An AI provider is required to scan. API-key mode needs no additional provider software. To use a Codex or Claude Code subscription, install and sign in to that provider's official CLI.

## Start your first scan

```sh
omniwarrant
```

OmniWarrant opens the dashboard at **http://127.0.0.1:6969**. The inline setup walks you through three steps:

1. **Connect a provider.** Save an OpenAI or Anthropic API key, or use an existing Codex or Claude Code login.
2. **Choose a project.** Browse with the native folder chooser or enter a directory path. On systems without a native chooser, use the built-in folder browser.
3. **Start the scan.** Review the settings and follow the scan's progress.

The dashboard runs in the background. Closing the browser leaves it running; running `omniwarrant` again reopens it. Use `omniwarrant --no-open` to start it without opening a browser, or `omniwarrant --port 6970` to choose another port.

## Providers

| Provider | Authentication | Billing |
| --- | --- | --- |
| OpenAI API | OpenAI API key | Your API account |
| Anthropic API | Anthropic API key | Your API account |
| Morph | Morph API key | Your Morph account |
| Custom endpoint | Any OpenAI-compatible API (Chat Completions or Responses), with a bearer key, a key in another header, or no key | Wherever the endpoint bills |
| Codex | Official Codex CLI login | ChatGPT plan limits or API billing, depending on the login |
| Claude Code | Official Claude Code CLI login | Your Claude plan's usage limits |

Connect a provider in **Settings** or use environment variables for API access:

```sh
export OPENAI_API_KEY='your-api-key'
omniwarrant scan /path/to/project --openai

export ANTHROPIC_API_KEY='your-api-key'
omniwarrant scan /path/to/project --anthropic

export MORPH_API_KEY='your-api-key'
omniwarrant scan /path/to/project --provider morph
```

A custom endpoint is set up in **Settings · Provider**: its name, base URL (usually ending in `/v1`), API (Chat Completions for most gateways and model servers, Responses for OpenAI and Azure OpenAI), and how it takes its key. It works with gateways such as OpenRouter or LiteLLM and with model servers on your machine such as vLLM, Ollama or LM Studio. When the endpoint cannot list its models, type the model ID. Scans need a model that supports tool calling.

For existing subscriptions:

```sh
codex login
omniwarrant scan /path/to/project --codex

claude auth login
omniwarrant scan /path/to/project --claude-code
```

OmniWarrant keeps control of the scanning workflow and source tools. Subscription adapters invoke the provider CLI in an isolated temporary directory with its native execution tools disabled. They reuse the CLI's authentication without copying its login tokens.

Use a current provider CLI that supports OmniWarrant's isolation flags. Model access and usage limits depend on your provider account. Subscription requests can be slower because each tool round invokes the CLI again.

Select a provider and model in Settings or from the terminal:

```sh
omniwarrant providers
omniwarrant config set provider codex
omniwarrant config set model gpt-6-sol
omniwarrant config set reasoning high
```

Switching the saved provider chooses its default model. A model supplied for an individual scan applies only to that scan. Resumed scans retain their original provider, model, and configuration.

## Dashboard

- **Dashboard:** project overview, open findings, severity counts, and recent scans.
- **Scans:** all projects, live activity, agent tasks, coverage, findings, and controls to stop or resume scans.
- **Findings:** code and pentest findings in one inbox: source or request/response evidence, validation, proof of concept, remediation guidance, notes, and manual open/resolved/dismissed status.
- **Pentests:** engagements against running web apps, their runs with live progress, and what each run found. See [Pentests](#pentests).
- **Settings:** provider credentials, model, reasoning effort, worker count, tool rounds, system instructions, and local configuration.

A scan with useful results and unfinished work is marked **Partial**. Its findings remain available, and resume retries unfinished tasks. A partial scan does not mean the codebase is clean.

## Pentests

A pentest tests a running web app from the outside, as an attacker would, inside a Docker sandbox whose only exit is a proxy that allows the hosts in scope. It maps the app, tests it, has each finding validated independently, and writes and runs a proof of concept for each one.

Every request a pentest sends carries the header `X-OmniWarrant-Engagement: <the pentest's ID>`, so the owner of a target can recognise the test's traffic and block it. The ID is the one in the pentest's address in the dashboard. The proxy sets the header on plain HTTP; inside HTTPS the sandbox's own tools (curl, Python, ffuf, sqlmap, the browser) send it. In the browser this makes cross-origin requests ask the other origin's permission first, as any custom header does.

Only test systems you are authorized to test. Each engagement records who authorized it, and the dashboard asks you to confirm again when the target or scope changes.

What a pentest needs:

- **Docker**, running (Docker Desktop, OrbStack or Colima). When one is installed but stopped, the Pentests page starts it. When none is installed, the page links to [Docker's install page](https://docs.docker.com/get-started/get-docker/); OmniWarrant does not download or install Docker for you.
- **A model** from OpenAI, Morph or a custom OpenAI-compatible endpoint. Pentests use the default provider when it can run them, otherwise the first of those that is connected.

Nothing else is installed by hand. The pentest engine runs in its own container, so no Python is needed. Its three images (the engine, the agent's sandbox with a browser and testing tools, and the egress proxy) are built on your machine before the first pentest and reused after that. OmniWarrant has not published prebuilt images, so nothing is pulled from a registry; once it does, they are pulled only by a digest recorded in the install.

### Docker Desktop and WSL 2 on Windows

On Windows the sandbox runs in Docker Desktop's Linux engine, which runs on WSL 2. You install both yourself, once; OmniWarrant never installs either.

1. Turn on WSL 2: in a terminal opened as administrator run `wsl --install --no-distribution`, then restart Windows. Virtualization must be on in the computer's BIOS or UEFI settings.
2. Install [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) with the WSL 2 backend, and keep it on Linux containers (the whale icon in the system tray has the switch).
3. Open OmniWarrant. When Docker Desktop is installed but not running, the Pentests page shows a **Start Docker Desktop** button. It starts the program installed under `Program Files\Docker\Docker` and waits until Docker answers, which can take a minute or two. If Docker Desktop is somewhere else, start it yourself and press **Check again**.

`omniwarrant doctor` checks the docker command, the engine and WSL 2, and says what to fix. Run OmniWarrant from Windows itself (PowerShell or a command prompt), not from inside a WSL distribution. The engine's container reaches Docker through `/var/run/docker.sock`, which Docker Desktop provides inside its own virtual machine; the project's tests never start Docker, so that path has not been tried on a real Docker Desktop yet.

Flows that need an email (sign-up confirmations, one-time codes, magic links) are not tested: OmniWarrant has no mailbox service, and a pentest has no inbox of its own.

Each engagement sets a time limit and a spend limit; a run stops at whichever comes first. The spend limit needs the model's price: Morph publishes its prices, and OpenAI prices are in `src/harnesses/pentest/engine/prices.json`. For other models only the time limit applies, and the Pentests page says so. Test-account passwords stay in the engagement file, are never returned by the dashboard API, and leave the host's disk as soon as they are handed to the engine's container.

Each run also keeps a record of the requests it made to its model (`usage.jsonl` in the run's folder), which the run's Cost tab and the Model usage page add up: tokens in, from the provider's cache and out, time, status, the cost where the model's price is known, and how many bytes each part of a request was. It holds counts and labels only (never a prompt, an answer, a command's output or an error's text) and stays on this machine. To stop counting the bytes of each part of a request, turn off Settings → Workspace → Model usage record → Count the size of each part of a request, or run `omniwarrant config set contextSizes off`; it applies to the runs started or resumed from then on.

## Terminal commands

```sh
omniwarrant scan                         # Scan the current directory
omniwarrant scan /path/to/project
omniwarrant scan . --workers 4 --steps 20
omniwarrant scan . --context 'Multi-tenant API; verify tenant isolation.'
omniwarrant scan . --json --fail-on high

omniwarrant scans                       # Current project's history
omniwarrant scans --all                 # All projects
omniwarrant show SCAN_ID
omniwarrant resume SCAN_ID --steps 30

omniwarrant findings --severity high --state open
omniwarrant status SCAN_ID:FINDING_ID resolved
omniwarrant note SCAN_ID:FINDING_ID 'Reviewed the authorization boundary.'

omniwarrant dashboard status
omniwarrant dashboard stop
omniwarrant version
omniwarrant help scan
```

`scans` and `findings` default to the current project; pass a directory or `--all` to broaden the scope. The dashboard always shows all projects. Use `omniwarrant help` or `omniwarrant COMMAND --help` for the full command reference.

Progress goes to stderr; `--json` writes the final report to stdout. Scan exit codes are `0` for complete, `1` for failed/partial or invalid input, `2` when an open validated finding meets `--fail-on`, and `130` for cancellation.

Ctrl+C saves a checkpoint for a terminal scan. Use Stop for a dashboard scan. Resume requires the same source snapshot; after changing the source, start a new scan. `omniwarrant dashboard stop` checkpoints scans owned by that dashboard before shutting it down.

## Data and source handling

OmniWarrant listens on loopback and stores its workspace under `~/.omniwarrant`:

```text
settings.json
credentials.json
secrets.json              # only when encryption of saved secrets is on: its marker, never the key
dashboard-<port>.json
dashboard-<port>.log
projects/<project-hash>/
  project.json
  scans/<scan-id>.json
  triage.json
pentests/<engagement-id>/
  engagement.json
  triage.json
  runs/<run-id>.json
  runs/<run-id>/          # the engine's report, events, transcript and proxy log
pentest/                  # the pentest engine, extracted by standalone executables
```

Use `OMNIWARRANT_HOME` or `--home DIRECTORY` to choose a different workspace. Reports include source evidence, coverage, configuration, usage, activity, and checkpoints. Triage carries forward across scans of the same project; older reports remain available in scan history.

Saved API keys are local plaintext in `credentials.json` until you turn on encryption (next section), with owner-only file permissions where supported. They are not returned by the dashboard API or included in reports. An API key in the environment takes precedence over a saved key. Provider login tokens remain managed by the provider CLI.

### Encrypting saved secrets (optional, off by default)

Settings → Workspace → Saved secrets, or `omniwarrant secrets enable`, encrypts the saved API keys, the test-account passwords and request-header values of your pentests, and the raw traces of their runs (`transcript.jsonl`, `proxy-log.jsonl` and `exchanges.jsonl`) with AES-256-GCM. Each value is sealed on its own, with a random nonce and the place it belongs to as authenticated data, and reads `enc:v1:…` on disk, so a sealed value moved to another place no longer opens. The pentest's report and event files are not sealed: the dashboard reads them and masks the credentials in what it shows.

```sh
omniwarrant secrets                 # is it on, where is the key, how much is sealed
omniwarrant secrets enable          # make the key if needed, seal what is saved, seal what is saved from now on
omniwarrant secrets rotate          # seal everything again under a new key
omniwarrant secrets disable         # write everything back as readable text
omniwarrant secrets reset --yes     # the key is lost: forget what it protected, to enter it again
```

The key is never in the data folder, so a copy or a backup of that folder does not carry it. It is the `OMNIWARRANT_SECRET_KEY` variable (32 bytes, base64 or hex) when that is set; otherwise a `secret.key` file in your configuration folder (`~/.config/omniwarrant` on Linux, `~/Library/Application Support/omniwarrant` on macOS, `%LOCALAPPDATA%\omniwarrant` on Windows; `OMNIWARRANT_SECRET_KEY_FILE` names another file), created readable by you only and never overwritten. A data folder chosen with `--home` or `OMNIWARRANT_HOME` has a file of its own there, `secret-<number>.key`, so that changing one folder's key does not lock another. OmniWarrant never makes a new key while the data folder holds sealed secrets, since it could not open them; without the key they stay sealed, the rest keeps working, and saving a secret is refused with the reason. **Keep a copy of the key somewhere else: if it is lost, the sealed secrets have to be entered again.** Starting a pentest needs the key when its passwords are sealed, and nothing is ever shown or written unmasked or readable because it is missing.

This protects a copy or a backup of the data folder, a folder you share, or a file picked up by mistake. It does not protect against a program running under your account, which can read the key as OmniWarrant does, and it does not protect a backup that also copies the key file (a backup of your whole user folder, for example).

Source collection honors `.gitignore` and `.omniwarrantignore`, skips symlinks and common credential/dependency/build paths, and records exclusions and incomplete coverage. Add sensitive paths to `.omniwarrantignore` before scanning.

Project code is read, not executed. Required source excerpts and paths are sent to your chosen remote AI provider; scanning is not offline inference. OpenAI API requests use `store: false`. Provider usage and retention policies still apply. Findings are AI source reviews, not proof of a successful runtime exploit. Each confirmed finding gets a proof of concept written from the source, with placeholders for the target and credentials. OmniWarrant does not run it: use it only against an instance you own or are authorized to test, or run a [pentest](#pentests) to have findings proven against a running app. The local scanner does not automatically modify code or create pull requests.

## Updating

OmniWarrant never looks for updates on its own unless you turn that on (Settings → Workspace, or `omniwarrant config set updateCheck on`). A copy with no release repository or no signing key built in asks nobody at all, even when you ask it to check. Settings → Workspace → Updates shows where updates would come from and the fingerprint of the key that signs them. Today it shows neither: OmniWarrant has not published a release, so there is nothing to update to.

```sh
omniwarrant update          # download, verify and install the newest release
omniwarrant update check    # only say whether there is one
```

Once releases exist, an update downloads the release for your system from the repository named in Settings, checks it against its published SHA-256 and the project's signature, confirms the new executable runs, and replaces the installed one. A running background dashboard restarts on the new version. Scan data stays in your workspace. An update is refused while a scan or pentest is running.

On macOS and Linux the release is a `.tar.gz` unpacked with the system's `tar`. On Windows it is a `.zip`, which OmniWarrant unpacks itself. Windows will not overwrite a program that is running, so the running `omniwarrant.exe` is renamed `omniwarrant.exe.old`, the new one takes its name, and OmniWarrant deletes the old file the next time it starts. If the new program cannot be put in place, the old one is put back.

A check asks the repository for its latest release and sends nothing about you or your work. `OMNIWARRANT_NO_UPDATE_CHECK=1` turns automatic checks off whatever the setting says. A copy run from source is updated with git.

## Privacy

OmniWarrant has no telemetry, no usage events, no account and no automatic update check, and it sends nothing to the people who make it. What leaves your machine is only what you set up yourself:

- requests to the AI provider you chose: source excerpts for scans, and target data for pentests (the consent screen names the provider);
- the requests a pentest sends to the targets in its scope, through its egress proxy;
- downloads you ask for: the packages and sandbox images a pentest needs, and an update when you request one.

The code OpenHack used for its own update service, install event, hosted account and mailbox, and its "Pro" page was removed (see [ORIGINE.md](ORIGINE.md)). Every address that points outside this repository (release repository, signing keys, image registry, documentation and source links) is in `src/shared/identity.ts`, empty until it is filled in, and `tests/identity.test.ts` fails if an OpenHack address or its release key comes back.

## Development

Install the Bun version pinned in `.bun-version`, then, in a copy of the source:

```sh
cd OmniWarrant
bun install --frozen-lockfile
bun run dev
```

The development UI runs at **http://localhost:5173** with hot reload, and its API defaults to port 6969. If an installed dashboard is already using that port:

```sh
OMNIWARRANT_DEV_API_PORT=6970 bun run dev
```

Development uses the same workspace unless you override `OMNIWARRANT_HOME`. To replay the complete onboarding flow against existing scan history, open `http://localhost:5173/?demo=onboarding#/`. Finishing setup starts a real scan and opens the full scan list. This replay is development-only and is excluded from production builds.

Validation does not call paid model APIs:

```sh
bun run check          # Types, deterministic tests, production build
bun run test:package   # Extracted package and dashboard lifecycle
bun audit
```

The pentest engine has its own tests, which use fakes for the model and the sandbox:

```sh
cd src/harnesses/pentest/engine
python3 -m venv .venv && .venv/bin/pip install -e ".[test]"
PYTHONPATH=src .venv/bin/python -m pytest
```

The terminal cancellation test uses Python 3's standard-library PTY support on macOS/Linux. This is a development test dependency, not an installation requirement for OmniWarrant.

## Building standalone executables

```sh
bun run build:standalone
bun run test:standalone
```

This creates `dist/omniwarrant` (or `dist/omniwarrant.exe`) for the build machine. To build all supported targets, or one target:

```sh
bun run build:all
bun run package:standalone --all

bun run build:standalone --target=bun-linux-x64
bun run package:standalone bun-linux-x64
```

Cross-platform executables are written to `dist/standalone/<platform>/`; versioned archives and checksums go to `dist/releases/`. `bun run release:key FILE` makes the release signing key pair: it writes the private key to FILE, which must be outside this repository, and prints the public key and its fingerprint for `RELEASE_KEYS` in `src/shared/identity.ts`. `bun run sign:release` signs each archive with the private key named by `OMNIWARRANT_RELEASE_KEY_FILE`; the in-app updater installs only signed releases. The private key never belongs in this repository. CI builds and smoke-tests each of the six targets on its corresponding operating system and architecture, including dashboard assets and start/reuse/stop behavior with no runtime on `PATH`.

The general build workflow uploads unsigned CI artifacts. The separate **Signed macOS builds** workflow runs manually from `main`: it signs with Developer ID, requires Apple notarization to succeed, tests the signed executable on its native architecture, and only then packages the archive and final checksums. It never publishes a release automatically. Windows publisher signing remains a separate release prerequisite. A successful cross-compile alone is not a native runtime test.

The macOS workflow uses these Actions secrets: `MACOS_CERTIFICATE_P12` (base64 PKCS#12 identity including the intermediate certificate), `MACOS_CERTIFICATE_PASSWORD`, `MACOS_SIGNING_IDENTITY`, `APPLE_NOTARY_KEY_P8`, `APPLE_NOTARY_KEY_ID`, and `APPLE_NOTARY_ISSUER`. Signing keys are imported into an isolated temporary keychain and removed after the job. No credentials belong in this repository. The workflow refuses to run against unmerged branches.

For local signing, set `OMNIWARRANT_SIGNING_IDENTITY`, `OMNIWARRANT_SIGNING_KEYCHAIN`, `OMNIWARRANT_NOTARY_KEY_FILE`, `OMNIWARRANT_NOTARY_KEY_ID`, and `OMNIWARRANT_NOTARY_ISSUER`, then run `bash scripts/macos/sign-and-notarize.sh dist/standalone/darwin-arm64/omniwarrant` (or the `darwin-x64` executable). An Apple rejection or timeout fails the command. Bare executable files cannot have notarization tickets stapled; Apple records their signed hashes. Never modify or re-sign an accepted binary before packaging it.

## License

Copyright (c) 2026 OmniWarrant. OmniWarrant is licensed under the **GNU Affero General Public License, version 3 only (AGPL-3.0-only)**. See [LICENSE](LICENSE) for the full terms, including source-sharing obligations for distribution and modified versions used over a network. OmniWarrant is provided without warranty as described in the license.

This license applies from the license-change commit onward. The previously published **v2.0.0** release and earlier MIT-licensed revisions retain their original MIT terms.

Source code and build instructions are in this repository. OmniWarrant is derived from OpenHack v2.1.1; see [NOTICE.md](NOTICE.md) and [ORIGINE.md](ORIGINE.md).

Third-party components retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Standalone distributions include Bun, font, and dependency license notices.
