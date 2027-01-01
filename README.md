# OmniWarrant

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/omniwarrant-logo-dark.png">
    <img src="docs/assets/omniwarrant-logo-light.png" alt="OmniWarrant" width="520">
  </picture>
</p>

<p align="center">
  <img src="docs/assets/screenshots/dashboard.webp" alt="Dashboard: the open findings by severity and what to fix first" width="410">
  <img src="docs/assets/screenshots/findings.webp" alt="A finding from a source scan: severity, weakness class, evidence and data flow" width="410">
  <img src="docs/assets/screenshots/pentest-graph.webp" alt="A pentest run: the routes of the target and where its findings are" width="410">
  <img src="docs/assets/screenshots/assistant.webp" alt="The Assistant" width="410">
</p>
<p align="center"><sub>Screenshots of the built-in demonstration: every name and finding in them is made up.</sub></p>

OmniWarrant is a local AI security tool. It reviews the source code of a project, and it pentests running web apps that you are authorized to test. Pick a project or a target, connect your own AI model provider, and review the findings in a browser dashboard or in your terminal.

It runs on your machine. It has no account, no server of its own and no telemetry. What leaves the machine is only what you set up yourself (see [Privacy](#privacy)).

**Only test what you are allowed to test.** A pentest sends real attack traffic to a real system. OmniWarrant refuses to save or run one until you confirm, by name, that you are authorized, and it asks again each time a run starts or resumes (see [Pentest safeguards](#pentest-safeguards)).

## Where it comes from

OmniWarrant is derived from OpenHack v2.1.1, which is licensed under AGPL-3.0-only, and it is licensed under AGPL-3.0-only too. [NOTICE.md](NOTICE.md) gives the exact point of departure (version, commit and where it was published), the license of what was taken and the origin of every file taken from another project. [ORIGINE.md](ORIGINE.md) (in French) keeps the history of the fork and what was cut.

The services OpenHack ran for its own product are not part of OmniWarrant: its update service, install event, hosted account and mailbox, and its "Pro" page were removed, and so were its name, addresses and visuals. OmniWarrant has not published a release yet.

## What it does

- **Source scans** read a project's code and report weaknesses. A scan maps the codebase, assigns focused reviews, challenges the candidate findings and judges the evidence. The code is read, never run. The proof of concept written for a confirmed finding is text for you to run yourself, against a system you own or may test; OmniWarrant does not run it.
- **Pentests** test a running web app from the outside, inside a Docker sandbox whose only exit is a proxy that allows the hosts in scope. See [Pentests](#pentests).
- **The Assistant** is a chat that can read the dashboard's data and a project's source with read-only tools. A risky action (starting a scan, changing settings, creating, editing or deleting a pentest, starting or resuming a run) is only proposed as a card, and happens when you approve it. Starting or resuming a pentest from a card goes through the same consent dialog as everywhere else. Once a chat has read text someone else wrote (findings, source files, folder and project names), triage, starting Docker, resuming or stopping a scan, stopping a pentest run and preparing the sandbox become cards too.
- **A findings inbox** keeps code and pentest findings together, with their evidence, your triage (status, reason, severity, disclosure state, notes) and exports to Markdown, ZIP, CSV, JSON and SARIF.

Scan history, findings, notes and configuration stay in your local workspace. The AI provider you chose processes the excerpts and data each job needs.

## Install

OmniWarrant has not published a release yet, so there is nothing to download, nothing for `install.sh` or `install.ps1` to install (they stop before they download anything), and nothing to update to. Until it does, run OmniWarrant from a copy of the source (see [Development](#development)). The installers and the in-app updater accept only releases signed with the project's own key.

**macOS and Linux:** once there is a release, `install.sh` installs the one for your system into `~/.local/bin`.

**Windows:** once there is a release, `install.ps1` downloads the `.zip` for your processor (x64 or ARM64), checks its SHA-256 and the project's signature before it unpacks anything, installs `omniwarrant.exe` into `%LOCALAPPDATA%\Programs\OmniWarrant` and adds that folder to your user PATH (`-NoPath` leaves your PATH alone, `-InstallDir` chooses another folder, `-Version` another release). It needs no administrator rights, and it never downloads or installs Docker. Run it with:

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

OmniWarrant opens the dashboard at **http://127.0.0.1:6969**. The inline setup shows first where your data can go (see [Privacy](#privacy)), then walks you through three steps:

1. **Connect a provider.** Save an OpenAI, Anthropic or Morph API key, or use an existing Codex or Claude Code login.
2. **Choose a project.** Browse with the native folder chooser or enter a directory path. On systems without a native chooser, use the built-in folder browser.
3. **Start the scan.** Review the settings and follow the scan's progress.

The dashboard runs in the background. Closing the browser leaves it running; running `omniwarrant` again reopens it. Use `omniwarrant --no-open` to start it without opening a browser (it prints a sign-in link that works once, for two minutes), or `omniwarrant --port 6970` to choose another port. It listens on `127.0.0.1` only, and only its owner may use it: `omniwarrant` opens the browser already signed in, so a page opened by typing the address says to run `omniwarrant` instead, and another program on the machine, which cannot read your data folder, is refused.

## Providers

| Provider | Authentication | Billing | Pentests |
| --- | --- | --- | --- |
| OpenAI API | OpenAI API key | Your API account | Yes |
| Anthropic API | Anthropic API key | Your API account | Yes |
| Morph | Morph API key | Your Morph account | Yes |
| Custom endpoint | Any OpenAI-compatible API (Chat Completions or Responses), with a bearer key, a key in another header, or no key | Wherever the endpoint bills | Yes |
| Codex | Official Codex CLI login | ChatGPT plan limits or API billing, depending on the login | Yes |
| Claude Code | Official Claude Code CLI login | Your Claude plan's usage limits | Yes |

Scans can use any of them. Pentests need one that can run them (the last column), because the pentest engine talks to the model itself.

Connect a provider in **Settings** or use environment variables for API access:

```sh
export OPENAI_API_KEY='your-api-key'
omniwarrant scan /path/to/project --openai

export ANTHROPIC_API_KEY='your-api-key'
omniwarrant scan /path/to/project --anthropic

export MORPH_API_KEY='your-api-key'
omniwarrant scan /path/to/project --provider morph
```

A custom endpoint is set up in **Settings · Provider**: its name, base URL (usually ending in `/v1`), API (Chat Completions for most gateways and model servers, Responses for OpenAI and Azure OpenAI), and how it takes its key. It works with gateways such as OpenRouter or LiteLLM and with model servers on your machine such as vLLM, Ollama or LM Studio (see [docs/LOCAL-MODELS.md](docs/LOCAL-MODELS.md) for pentests on a local model). The base URL holds no user name, password, query or fragment (the key goes in its own field, never in the address), and a key is sent only over https or to this machine; an endpoint with no key may use plain http. When the endpoint cannot list its models, type the model ID. Scans need a model that supports tool calling.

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

- **Assistant:** the chat described above.
- **Dashboard:** project overview, open findings, severity counts, and recent scans.
- **Scans:** all projects, live activity, agent tasks, coverage, findings, and controls to stop or resume scans.
- **Findings:** code and pentest findings in one inbox: source or request/response evidence, validation, proof of concept, remediation guidance, notes, and your triage. Remediation guidance is advice: OmniWarrant never changes your code.
- **Pentests:** engagements against running web apps, their runs with live progress, and what each run found. See [Pentests](#pentests).
- **Scope:** saved scopes and clients, as records of who authorized a test and which hosts it covers. A saved scope is never consent: a run still asks for it.
- **Projects:** the projects OmniWarrant has scanned.
- **GitHub:** optional. Under "My repositories", connect your account with a code (no password, no token to paste), pick one of the repositories you allow and press Analyze. Under "Audit a public repository", paste a link; no account is needed. Either way the code is copied to this machine with git and scanned like any folder; nothing is run or tested online. See [docs/GITHUB.md](docs/GITHUB.md).
- **Settings:** provider credentials and model, system instructions, skills, limits, workspace (saved secrets, updates, model usage record), data (backup and restore), privacy, and installation health.

A scan with useful results and unfinished work is marked **Partial**. Its findings remain available, and resume retries unfinished tasks. A partial scan does not mean the codebase is clean.

## Use it from your own AI app (MCP)

Claude Code, the Claude app or any other app that speaks [MCP](https://modelcontextprotocol.io/) can work OmniWarrant with the same tools as the Assistant: read projects, scans, findings, reports and pentest records, start audits with your own instructions, set up and start pentests, triage, export, and change settings.

1. Switch it on: Settings, Tools, **Let a connected AI app in** (off by default).
2. Copy the command shown there and run it once. For Claude Code it is `claude mcp add --scope user omniwarrant -- <bun> <omniwarrant> mcp`.
3. Ask your app, for example: "Audit this folder with OmniWarrant, and look closely at the login code."

What stays with you:

- Anything that changes something, starts a scan or starts testing waits for your **Run** on a card in the dashboard. Starting or resuming a test also asks you to confirm you are authorized. The app cannot answer a card.
- The app never types or reads a password, an API key or a token, cannot switch its own access on, and cannot add an MCP server, install an update or delete a chat.
- What the app reads goes to its own AI provider, under that provider's terms. Each call is recorded (Settings, Privacy), and strict offline mode refuses it.


## Desktop app

The dashboard can also run in a window of its own instead of a browser tab. The window is made with [Electron](https://www.electronjs.org/) and runs from a copy of the source; a standalone executable does not include it. It is written for Windows, macOS and Linux and has been tried on Windows only.

```sh
bun install --frozen-lockfile
bun run build
bun run desktop:setup    # once: downloads Electron (about 150 MB) into desktop/
bun run desktop          # the same as: omniwarrant app
```

On Windows you can then double-click `desktop/OmniWarrant.cmd`. The first start also writes a shortcut beside it, `OmniWarrant.lnk`, which opens the app with no console window and can be copied to your desktop.

- It starts the background dashboard, or reuses the one that is running, and signs the window in with a one-time link, which is never logged or saved. The session cookie stays in memory.
- Closing the window leaves the dashboard, with its scans and pentests, running. `omniwarrant dashboard stop` stops it.
- The window loads only the dashboard on `127.0.0.1`. Other web links open in your browser. The page is sandboxed with no access to Node, and every permission is refused except writing to the clipboard (the Copy buttons).
- There is no update check and no telemetry. The only download is the one `bun run desktop:setup` makes.

## Pentests

A pentest tests a running web app from the outside, as an attacker would, inside a Docker sandbox whose only exit is a proxy that allows the hosts in scope. It maps the app, tests it with several workers, has findings validated by a separate review, and replays a proof of concept for each finding inside the sandbox. The testers have their own headless browser and, where the pentest allows scanners, ffuf, sqlmap, nuclei, katana, dalfox and nmap, all through that proxy (nmap's port probes are the one traffic that cannot carry the pentest's marking header; a marked request goes to the target before each scan). Results you already have from nmap, httpx, ffuf or nuclei, and files that describe your API (OpenAPI or Swagger, a Postman collection, a HAR recording; only addresses, methods and parameter names are read from them), can be imported as unverified leads; what any scanner reports is a lead to check, never a finding by itself.

### Pentest safeguards

These exist so that a pentest is only run with permission, and so that the owner of a target can recognise it and block it. None of them can be turned off: there is no setting, flag or environment variable for that, and a change to the code must keep each one at least as strict. [docs/PENTEST-SAFEGUARDS.md](docs/PENTEST-SAFEGUARDS.md) says what enforces each one and which tests cover it.

- **Authorization confirmation.** A pentest cannot be saved or run without your confirmation that you may test the target and the name of who authorized it. The engine refuses to start without both.
- **Consent screens.** Starting or resuming a run, from any page or from the Assistant, goes through a consent dialog whose box starts unticked each time. It asks again when the target or the scope changes.
- **Traffic marker.** Every request a pentest sends carries the header `X-OmniWarrant-Engagement: <the pentest's ID>`, so the owner of a target can recognise the test's traffic and block it. The ID is the one in the pentest's address in the dashboard. The proxy sets the header on plain HTTP; inside HTTPS the sandbox's own tools (curl, Python, ffuf, the browser) send it. The one exception is a port scan's probes (below). In the browser this makes cross-origin requests ask the other origin's permission first, as any custom header does.
- **Scope and pacing.** The sandbox's only exit is the egress proxy. It refuses hosts outside the scope you confirmed, refuses internal addresses that a name later resolves to, and paces requests. Bare wildcard scopes are rejected.
- **Non-destructive default.** Destructive tests are off unless the owner of the pentest allows them (the exceptions are the throwaway challenges OmniWarrant starts to measure itself and a local practice lab picked in New pentest, where the box starts ticked), and a command guard refuses damaging commands from every caller.
- **The record.** Who confirmed the authorization, the scope and the pentest's ID are stored with every run, with a chained journal that `omniwarrant verify` checks offline. It can also be signed with a key kept on your machine (`omniwarrant signing enable`).
- **Autonomous runs never wait for a human.** A run has no one to click an approval. Where one would be asked, the code answers, and the answer is recorded in the run.
- **Port scans.** nmap's port probes cannot carry that header. Before each scan a marked request is sent to the target through the proxy, and if it cannot be delivered there is no scan. The scan is a connect scan through the proxy, which keeps the scope and the pace, and it is written in the run's record.

### What a pentest needs

- **Docker**, running (Docker Desktop, OrbStack or Colima). When one is installed but stopped, the Pentests page starts it. When none is installed, the page links to [Docker's install page](https://docs.docker.com/get-started/get-docker/); OmniWarrant does not download or install Docker for you.
- **A model** from OpenAI, Anthropic, Morph or a custom OpenAI-compatible endpoint, or your own signed-in Claude Code or Codex. A pentest uses the default provider, otherwise the first one connected (API keys before Claude Code and Codex), unless you chose a model for that pentest. With Claude Code or Codex, your program answers on your computer with no tools of its own; a pentest uses a lot of your plan's limits, and your provider's conditions on the use of a subscription by third-party software apply. Codex pentests are untested.

Nothing else is installed by hand. The pentest engine runs in its own container, so no Python is needed. Its three images (the engine, the agent's sandbox with a browser and testing tools, and the egress proxy) are built on your machine before the first pentest and reused after that. OmniWarrant has not published prebuilt images, so nothing is pulled from a registry; once it does, they are pulled only by a digest recorded in the install. [docs/SANDBOX.md](docs/SANDBOX.md) describes what runs and how it is locked down.

### Docker Desktop and WSL 2 on Windows

On Windows the sandbox runs in Docker Desktop's Linux engine, which runs on WSL 2. You install both yourself, once; OmniWarrant never installs either.

1. Turn on WSL 2: in a terminal opened as administrator run `wsl --install --no-distribution`, then restart Windows. Virtualization must be on in the computer's BIOS or UEFI settings.
2. Install [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) with the WSL 2 backend, and keep it on Linux containers (the whale icon in the system tray has the switch).
3. Open OmniWarrant. When Docker Desktop is installed but not running, the Pentests page shows a **Start Docker Desktop** button. It starts the program installed under `Program Files\Docker\Docker` and waits until Docker answers, which can take a minute or two. If Docker Desktop is somewhere else, start it yourself and press **Check again**.

`omniwarrant doctor` checks the docker command, the engine and WSL 2, and says what to fix. Run OmniWarrant from Windows itself (PowerShell or a command prompt), not from inside a WSL distribution. The engine's container reaches Docker through `/var/run/docker.sock`, which Docker Desktop provides inside its own virtual machine; the project's tests never start Docker, so that path has not been tried on a real Docker Desktop yet.

### Limits, cost and what is not tested

Flows that need an email (sign-up confirmations, one-time codes sent by mail, magic links) are not tested: OmniWarrant has no mailbox service, and a pentest has no inbox of its own.

Each engagement sets a time limit and a spend limit; a run stops at whichever comes first. The spend limit needs the model's price: one you enter in Settings, one the provider publishes (Morph does), or the built-in list in `src/harnesses/pentest/engine/prices.json`. For a model with no price the spend limit cannot stop a run, and the Pentests page says so; the time limit and the caps on tokens and model turns still apply. Test-account passwords stay in the engagement file, are never returned by the dashboard API, and leave the host's disk as soon as they are handed to the engine's container.

Each run also keeps a record of the requests it made to its model (`usage.jsonl` in the run's folder), which the run's Cost tab and the Model usage page add up: tokens in, from the provider's cache and out, time, status, the cost where the model's price is known, and how many bytes each part of a request was. It holds counts and labels only (never a prompt, an answer, a command's output or an error's text) and stays on this machine. To stop counting the bytes of each part of a request, turn off Settings → Workspace → Model usage record → Count the size of each part of a request, or run `omniwarrant config set contextSizes off`; it applies to the runs started or resumed from then on.

## Terminal commands

```sh
omniwarrant scan                         # Scan the current directory
omniwarrant scan /path/to/project
omniwarrant scan . --workers 4 --steps 20
omniwarrant scan . --context 'Multi-tenant API; verify tenant isolation.'
omniwarrant scan . --json --fail-on high
omniwarrant scan . --sarif results.sarif # Also write the confirmed findings as SARIF

omniwarrant scans                       # Current project's history
omniwarrant scans --all                 # All projects
omniwarrant show SCAN_ID
omniwarrant resume SCAN_ID --steps 30

omniwarrant findings --severity high --state open
omniwarrant findings --state open --format markdown
omniwarrant findings --format sarif > results.sarif
omniwarrant status SCAN_ID:FINDING_ID false_positive
omniwarrant status SCAN_ID:FINDING_ID risk_accepted --reason 'Internal tool, behind the VPN'
omniwarrant note SCAN_ID:FINDING_ID 'Reviewed the authorization boundary.'

omniwarrant pentest list                # Read and cancel pentests; it never starts one
omniwarrant pentest findings PENTEST_ID --fail-on high
omniwarrant pentest report PENTEST_ID RUN_ID > report.md
omniwarrant pentest cancel PENTEST_ID
omniwarrant verify report-bundle.zip    # Check a run's report bundle offline

omniwarrant doctor                      # Check Docker, WSL 2, the port, the images
omniwarrant docker status
omniwarrant backup                      # Save your data to a dated archive, keys left out
omniwarrant restore ARCHIVE --yes

omniwarrant dashboard status
omniwarrant dashboard stop
omniwarrant version
omniwarrant help scan
```

`scans` and `findings` default to the current project; pass a directory or `--all` to broaden the scope. The dashboard always shows all projects. Use `omniwarrant help` for the list of commands, and `omniwarrant help scan` (or the name of any other command) for the full reference of one.

A pentest can be started or resumed only from the dashboard (or an Assistant card), where the consent dialog is: the command line reads and cancels pentests, and has no word that starts one.

Progress goes to stderr; `--json` writes the final report to stdout. Scan exit codes are `0` for complete, `1` for failed/partial or invalid input, `2` when an open validated finding meets `--fail-on`, and `130` for cancellation.

Ctrl+C saves a checkpoint for a terminal scan. Use Stop for a dashboard scan. Resume requires the same source snapshot; after changing the source, start a new scan. `omniwarrant dashboard stop` checkpoints scans owned by that dashboard before shutting it down.

Findings leave as files that OmniWarrant makes on your machine and never uploads: [docs/EXPORT.md](docs/EXPORT.md) covers the command line and [docs/REPORTS.md](docs/REPORTS.md) the dashboard's Export window.

## Data and source handling

OmniWarrant stores its workspace under `~/.omniwarrant`:

```text
settings.json
credentials.json          # your saved provider keys (sealed when encryption is on)
secrets.json              # only when encryption of saved secrets is on: its marker, never the key
outbound.jsonl            # the record of connections made out of this machine
chats/                    # the Assistant's conversations
library/                  # saved scopes and clients
backups/                  # archives made by omniwarrant backup
dashboard-<port>.json
dashboard-<port>.session-key   # signs the browsers the dashboard signed in (never shown)
dashboard-<port>.log
github.json               # only if you connect GitHub: the app's client ID and your account name, no secret
repositories/             # copies of the GitHub repositories you analyzed or audited
projects/<project-hash>/
  project.json
  scans/<scan-id>.json
  triage.json
pentests/<engagement-id>/
  engagement.json
  triage.json
  runs/<run-id>.json
  runs/<run-id>/          # the engine's report, events, transcript and proxy log
  runs/<run-id>.authorization/   # the run's record of who authorized what
pentest/                  # the pentest engine, extracted by standalone executables
```

Use `OMNIWARRANT_HOME` or `--home DIRECTORY` to choose a different workspace. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) lists every file. Reports include source evidence, coverage, configuration, usage, activity, and checkpoints. Triage carries forward across scans of the same project; older reports remain available in scan history.

Saved API keys are local plaintext in `~/.omniwarrant/credentials.json` until you turn on encryption (next section), with owner-only file permissions where supported. They are not returned by the dashboard API or included in reports. An API key in the environment takes precedence over a saved key. Provider login tokens remain managed by the provider CLI.

### Backups

`omniwarrant backup` (or Settings → Data) saves your scans, findings, pentests with their evidence, chats and settings to one dated archive, and `omniwarrant restore` puts one back. A backup never holds your saved provider keys, the test-account passwords or header values of your pentests, or any key file, and there is no option that adds them; a restored pentest needs its test accounts entered again. See [docs/BACKUP.md](docs/BACKUP.md).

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

### Source handling

Source collection honors `.gitignore` and `.omniwarrantignore`, skips symlinks and common credential/dependency/build paths, and records exclusions and incomplete coverage. Add sensitive paths to `.omniwarrantignore` before scanning. A file or folder whose name holds a line break, a direction override or an invisible character is not read: it is named, spelled out, among the omissions, and the scan is reported as incomplete.

Project code is read, not executed. Required source excerpts and paths are sent to your chosen remote AI provider; scanning is not offline inference. OpenAI API requests use `store: false`. Provider usage and retention policies still apply. Findings are AI source reviews, not proof of a successful runtime exploit. Each confirmed finding gets a proof of concept written from the source, with placeholders for the target and credentials. OmniWarrant does not run it: use it only against an instance you own or are authorized to test, or run a [pentest](#pentests) to have findings proven against a running app. OmniWarrant does not automatically modify code or create pull requests.

## Privacy

OmniWarrant has no telemetry, no usage events, no account and no automatic update check (an optional one exists and is off until you turn it on, see Updating), and it sends nothing to the people who make it. What leaves your machine is only what you set up yourself:

- requests to the AI provider you chose: source excerpts for scans, and target data for pentests (the consent screen names the provider, and a fallback provider only if you chose one);
- the requests a pentest sends to the targets in its scope, through its egress proxy;
- downloads you ask for: the packages and sandbox images a pentest needs, Electron for the [desktop app](#desktop-app), and an update when you request one.
- if you turn on **Check availability live** in the list of practice targets, one short request to each hosted practice site listed there, about once a minute while the list is open.
- when you press **Download** for a set of challenges or **Start** on a local practice lab, the download of that set's or lab's repository and of the container images it needs.

Every connection OmniWarrant makes itself through its own network gate (the model provider, downloads, updates) is written to a local record, `~/.omniwarrant/outbound.jsonl`: the host, why, when and how many bytes, never a path, a header, a key or any content. A program it starts that connects on its own (a model command line, Docker, the pentest engine) cannot be measured, so the record only notes that work was handed over; a pentest's requests to its targets go through the egress proxy and are kept in the run's own traffic record. Settings → Privacy lists every way out in one line each, shows that record, and has **strict offline mode** (`omniwarrant config set strictOffline on`), which makes OmniWarrant connect to nothing but the chosen model provider. Strict offline mode does not block the requests of a pentest to its targets: they are the test, and the proxy keeps them in scope.

A new outbound feature must be opt-in and off by default, listed on the Privacy screen, recorded in that log and covered by a test that fails if it is on by default. Every address that points outside this repository (release repository, signing keys, image registry, documentation and source links) is in `src/shared/identity.ts`, empty until the owner fills it in, and `tests/identity.test.ts` fails if an OpenHack address or its release key comes back.

## Updating

OmniWarrant never looks for updates on its own unless you turn that on (Settings → Workspace, or `omniwarrant config set updateCheck on`). A copy with no release repository or no signing key built in asks nobody at all, even when you ask it to check. Settings → Workspace → Updates shows where updates would come from and the fingerprint of the key that signs them. Today it shows neither: OmniWarrant has not published a release, so there is nothing to update to.

```sh
omniwarrant update          # download, verify and install the newest release
omniwarrant update check    # only say whether there is one
```

Once releases exist, an update downloads the release for your system from the repository named in Settings, checks it against its published SHA-256 and the project's signature, confirms the new executable runs, and replaces the installed one. A running background dashboard restarts on the new version. Scan data stays in your workspace. An update is refused while a scan or pentest is running.

On macOS and Linux the release is a `.tar.gz` unpacked with the system's `tar`. On Windows it is a `.zip`, which OmniWarrant unpacks itself. Windows will not overwrite a program that is running, so the running `omniwarrant.exe` is renamed `omniwarrant.exe.old`, the new one takes its name, and OmniWarrant deletes the old file the next time it starts. If the new program cannot be put in place, the old one is put back.

A check asks the repository for its latest release and sends nothing about you or your work. `OMNIWARRANT_NO_UPDATE_CHECK=1` turns automatic checks off whatever the setting says. A copy run from source is updated with git.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the parts fit together, where data lives and what may leave the machine.
- [docs/PENTEST-SAFEGUARDS.md](docs/PENTEST-SAFEGUARDS.md): each safeguard, the code that enforces it and the tests that cover it.
- [docs/SANDBOX.md](docs/SANDBOX.md): the pentest sandbox, its network and its limits.
- [docs/LOCAL-MODELS.md](docs/LOCAL-MODELS.md): pentests on a model you run yourself.
- [docs/GITHUB.md](docs/GITHUB.md): scanning your GitHub repositories, and auditing a public one from its link.
- [docs/REPORTS.md](docs/REPORTS.md) and [docs/EXPORT.md](docs/EXPORT.md): exporting findings and reports.
- [docs/BACKUP.md](docs/BACKUP.md): backing up and restoring your data.
- [docs/TESTING.md](docs/TESTING.md): how to run and write tests.
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md): measuring OmniWarrant yourself on a public test suite, what it costs and how to read the results.
- [docs/RELEASING.md](docs/RELEASING.md): how a release is built, signed and published, and how to check one.
- [docs/coverage-gaps.md](docs/coverage-gaps.md): what OmniWarrant still misses against attacks seen in real life (in French).
- [SECURITY.md](SECURITY.md): authorized use, and how to report a flaw in OmniWarrant.
- [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [CHANGELOG.md](CHANGELOG.md).
- [AGENTS.md](AGENTS.md) and [DECISIONS.md](DECISIONS.md): the rules the code follows and the owner's product decisions.
- [NOTICE.md](NOTICE.md), [ORIGINE.md](ORIGINE.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): where the code comes from and what it includes.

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

Development uses the same workspace unless you override `OMNIWARRANT_HOME`. `bun run dev:demo` serves made-up data instead, with a permanent banner: nothing real is read, saved or sent, and every change is refused. To replay the first-run setup against existing scan history, add `?onboarding` to the address, as in `http://localhost:5173/?onboarding#/` (the dashboard's development build has a **Demo onboarding** button for it).

Validation does not call paid model APIs or start containers:

```sh
bun run check          # Types, deterministic tests, production build
bun run lint           # Biome
bun run test:package   # Extracted package and dashboard lifecycle
bun audit
```

The pentest engine has its own tests (Python 3.11 or newer), which use fakes for the model and the sandbox:

```sh
cd src/harnesses/pentest/engine
python3 -m venv .venv && .venv/bin/pip install -e ".[test]"
PYTHONPATH=src .venv/bin/python -m pytest
```

The terminal cancellation test uses Python 3's standard-library PTY support on macOS/Linux. This is a development test dependency, not an installation requirement for OmniWarrant. [docs/TESTING.md](docs/TESTING.md) says what a test may and may not do, and how the tests behave on Windows. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request: the pentest safeguards are not up for change.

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

Cross-platform executables are written to `dist/standalone/<platform>/`; versioned archives and checksums go to `dist/releases`. `bun run release:key FILE` makes the release signing key pair: it writes the private key to FILE, which must be outside this repository, and prints the public key and its fingerprint for `RELEASE_KEYS` in `src/shared/identity.ts`. `bun run sign:release` signs each archive with the private key named by `OMNIWARRANT_RELEASE_KEY_FILE`; the in-app updater installs only signed releases. The private key never belongs in this repository. [docs/RELEASING.md](docs/RELEASING.md) has the whole release procedure. CI builds and smoke-tests each of the six targets on its corresponding operating system and architecture, including dashboard assets and start/reuse/stop behavior with no runtime on `PATH`.

The general build workflow uploads unsigned CI artifacts. The separate **Signed macOS builds** workflow runs manually from `main`: it signs with Developer ID, requires Apple notarization to succeed, tests the signed executable on its native architecture, and only then packages the archive and final checksums. It never publishes a release automatically. Windows publisher signing remains a separate release prerequisite. A successful cross-compile alone is not a native runtime test.

The macOS workflow uses these Actions secrets: `MACOS_CERTIFICATE_P12` (base64 PKCS#12 identity including the intermediate certificate), `MACOS_CERTIFICATE_PASSWORD`, `MACOS_SIGNING_IDENTITY`, `APPLE_NOTARY_KEY_P8`, `APPLE_NOTARY_KEY_ID`, and `APPLE_NOTARY_ISSUER`. Signing keys are imported into an isolated temporary keychain and removed after the job. No credentials belong in this repository. The workflow refuses to run against unmerged branches.

For local signing, set `OMNIWARRANT_SIGNING_IDENTITY`, `OMNIWARRANT_SIGNING_KEYCHAIN`, `OMNIWARRANT_NOTARY_KEY_FILE`, `OMNIWARRANT_NOTARY_KEY_ID`, and `OMNIWARRANT_NOTARY_ISSUER`, then run `bash scripts/macos/sign-and-notarize.sh dist/standalone/darwin-arm64/omniwarrant` (or the `darwin-x64` executable). An Apple rejection or timeout fails the command. Bare executable files cannot have notarization tickets stapled; Apple records their signed hashes. Never modify or re-sign an accepted binary before packaging it.

## License

OmniWarrant is licensed under the **GNU Affero General Public License, version 3 only (AGPL-3.0-only)**. See [LICENSE](LICENSE) for the full terms, including source-sharing obligations for distribution and modified versions used over a network. OmniWarrant is provided without warranty as described in the license.

It is derived from OpenHack v2.1.1, Copyright (c) 2026 OpenHack, which is under the same license. OpenHack releases up to v2.0.0 were published under the MIT License; the code here comes from v2.1.1. Every change made since is recorded in the git history. See [NOTICE.md](NOTICE.md) and [ORIGINE.md](ORIGINE.md).

Source code and build instructions are in this repository. Third-party components retain their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Standalone distributions include Bun, font, and dependency license notices.
