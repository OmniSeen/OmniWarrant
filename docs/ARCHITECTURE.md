# Architecture

How OmniWarrant is put together, and where to look in the code. Paths are relative to the repository root. `tests/docs.test.ts` checks that every path written as a code span in these documents exists, so a moved file is noticed.

## What it is

OmniWarrant is a local tool with two jobs:

- **Source scans** read a project's code with an AI model and report weaknesses. The code is read, never run. The proof of concept a scan writes for a confirmed finding is text for the user to run themselves, and nothing may claim it was run.
- **Pentests** test a running web application from the outside, inside a Docker sandbox, and only against targets the user confirmed they are authorized to test.

Everything runs on the user's machine. OmniWarrant has no server of its own, needs no account and does not phone home. It never changes the user's code: there is no automatic remediation.

## The parts

```text
  browser (web/) ---- loopback only ----> dashboard server (src/server/) --+
                                                                           |
  terminal ----> omniwarrant CLI (src/cli/): runs a scan itself, or -------+
                 starts the dashboard server in the background             |
                                                                           v
                                              core services (src/core/) and the workspace folder, ~/.omniwarrant
                                                          |                              |
                                                          v                              v
                                            code-scanning harness              pentest harness
                                            (reads code, never runs it)        (starts the engine in Docker,
                                                          |                     see docs/SANDBOX.md)
                                                          |                              |
                                                          +--------------+---------------+
                                                                         v
                                                  the model provider the user chose (src/providers/)
```

| Where | What it holds |
|---|---|
| `bin/omniwarrant` | The launcher. It loads the built CLI. |
| `src/cli/` | Commands and their help, argument parsing, terminal output, and starting and stopping the background dashboard. |
| `src/server/` | The loopback HTTP server and its API routes, the request checks, and the dashboard's static files. |
| `src/shared/` | Contracts shared with the web app: schemas and types for settings, scans, pentests, chats and providers. |
| `src/core/` | Services both harnesses use: the workspace (settings, scans, triage), the Assistant's chats and tools, saved credentials, and safe file helpers. |
| `src/providers/` | Clients for the model providers (OpenAI-style APIs, Anthropic, custom endpoints, and the Codex and Claude Code command lines), their model lists, and the connection test of a provider that can run pentests (`src/providers/connection-test.ts`). |
| `src/harnesses/code-scanning/` | The source scanner. |
| `src/harnesses/pentest/` | The pentest harness on the host: Docker handling, images, the runner, and the store for engagements, runs and triage. |
| `src/harnesses/pentest/engine/` | The Python engine that runs inside its own container: its tests, Dockerfiles and proxy. |
| `web/` | The React and Vite dashboard. Shared controls are in `web/src/components/controls/`. |
| `scripts/` | Build, packaging, signing and package-test scripts, and `scripts/verify.ts`, which replays CI on a developer's machine. |
| `tests/` | TypeScript tests, mirroring `src/`. |
| `docs/` | These documents. |

## A source scan

1. **Snapshot.** The project is read once into memory (`src/harnesses/code-scanning/project.ts`), honoring `.gitignore` and `.omniwarrantignore` and skipping symlinks and common credential, dependency and build paths. Model tools never reopen paths the model supplies.
2. **Plan.** The source is split into segments so that every character is assigned to a review (`src/harnesses/code-scanning/coverage.ts`), and a static import graph gives navigation leads (`src/harnesses/code-scanning/source-graph.ts`). Risk decides only the order of the reviews: manifests first, then the files that match an attack family's patterns (the most exposed file of each family before the second most exposed of any), then the rest, with tests and documentation last. A scan that stops early, at its spend limit for example, has then read the likeliest places first. The patterns are the pentest's own, ported from `src/harnesses/pentest/engine/src/ph4/source_hints.py` to `src/harnesses/code-scanning/source-risk.ts`; the cases both sides run are in `src/harnesses/pentest/engine/tests/source_risk_cases.json`. Nothing is skipped: a file that matches nothing is still reviewed, and the scan page shows each review's static risk.
3. **Review.** The scan maps trust boundaries and lists the defenses that many routes share, such as middleware, wrappers, validators and sanitizers (`src/harnesses/code-scanning/gates.ts`). Then agents review focused areas such as access and identity, input and execution, and data and business logic. They have four read-only tools: list files, read a file, search, and follow the import graph (`src/harnesses/code-scanning/tools.ts`).
4. **Challenge and judge.** Candidate findings are checked against the source, validated independently and judged. Each of the three reviewers receives the list of shared defenses and decides three gates: the code is reachable, the attacker controls what reaches it, and exploiting it gives the attacker something they lack. A finding is confirmed only when all three pass, and a rejection stands only when it cites the code that stops the attack and that code is found in the source at the cited lines; anything less stays uncertain for a person to read (`src/harnesses/code-scanning/gates.ts::settleReview`). Duplicates are merged (`src/harnesses/code-scanning/consolidate.ts`).
5. **Proof of concept.** A confirmed finding gets a proof of concept written from the source, with placeholders for the target and credentials. A check flags a script that contacts hosts of its own or runs risky commands (`src/harnesses/code-scanning/scanner.ts::pocWarnings`).
6. **Sweep.** For each confirmed finding, the scan searches the snapshot for other places with the same root cause. The model chooses literal search strings, the harness runs the search itself and lists the places (at most twelve per finding, with tests and documentation left out), and the model gives each place one disposition: a new finding, which goes through the same review as any other; eliminated, by code it cites and that is found in the source; or downgraded. A sweep files at most five new findings and a scan twenty-five, and one sweep runs at a time so that a place is judged once. The scan ends with a count, candidates = confirmed + eliminated + downgraded, that is checked against the list of candidates the hunters and the sweeps filed (`src/harnesses/code-scanning/sweep.ts`, `src/shared/sweep.ts::scanTally`).
7. **Storage.** Reports are saved as JSON after every change, so a scan can be stopped and resumed from its checkpoint (`src/harnesses/code-scanning/store.ts`). Triage (open, resolved, dismissed, notes) carries forward across scans of the same project.

The scan sends the source excerpts it needs to the model provider the user chose.

## A pentest

1. **Engagement.** The person describes the target, the scope, who authorized the test, the rules, test accounts and limits in the dashboard (`web/src/pages/pentests/`), or approves a card proposed by the Assistant. The server validates it with `src/shared/pentest.ts` and stores it (`src/harnesses/pentest/pentests.ts`). Test-account passwords and header values stay on the server; the API returns only labels and names.
2. **Consent.** Starting or resuming a run goes through the consent dialog, `web/src/pages/pentests/PentestConsent.tsx`, whether the person starts it from a page of the dashboard or from an Assistant's card. The dialog asks who authorized the test, and the server keeps each consent, dated, on the run's record (`src/core/run-consent.ts` for the dashboard's pages, `src/core/chat-consent.ts` for the cards).
3. **Preparation.** The server checks that Docker and a model are ready, makes the three sandbox images present (`src/harnesses/pentest/images.ts`), pulled by a recorded digest or built from Dockerfiles whose base images are pinned and whose downloads are checked ("Pinned builds" in `docs/SANDBOX.md`), and writes the engine's engagement file.
4. **Launch.** The runner starts the engine in its own container, hands it the engagement and the key, and reads its progress as JSON lines (`src/harnesses/pentest/runner.ts`). The engagement also carries the model's context window and whether its conversation is shortened as it nears that size, as set on the provider's card in Settings (`src/shared/context.ts`); `docs/LOCAL-MODELS.md` explains both.
5. **The engine** (`src/harnesses/pentest/engine/src/ph4/pentest.py`) starts the sandbox (`src/harnesses/pentest/engine/src/ph4/sandbox.py`), marks the traffic (`src/harnesses/pentest/engine/src/ph4/marker.py`), maps the application (`src/harnesses/pentest/engine/src/ph4/recon.py`), and tests it with several workers on a shared graph (`src/harnesses/pentest/engine/src/ph4/loop.py`, `src/harnesses/pentest/engine/src/ph4/swarm.py` and `src/harnesses/pentest/engine/src/ph4/graph.py`). Each worker also notes what it tested (the route, the method, who it sent the request as, the status) and what it did not test, with two tools that send nothing to the target (`src/harnesses/pentest/engine/src/ph4/observations.py`): an assignment that finds nothing is closed with that scope, and the dashboard and the report show it, so a result of "no findings" is never shown without what it covers. The depth of the mapping behind such a result is counted as well, by the platform and never from what a tester says (`src/harnesses/pentest/engine/src/ph4/mapping_gate.py`): the mapping probe counts the wordlist entries it asked for, the directories it asked them under and the scripts it read, and the testers' commands that ran are read for the methods they sent. A tester that is about to finish with no findings while a method matrix or a script read is missing is advised once, in a message from the platform; nothing is stopped or blocked, and the numbers go in the report's `mapping_quality` and in the run page's "Mapping quality" card. A review pass merges and filters the reports (`src/harnesses/pentest/engine/src/ph4/review.py`), an independent replay confirms each finding (`src/harnesses/pentest/engine/src/ph4/validate.py`), and a proof-of-concept script is run twice, once as the attack and once as a control that must fail (`src/harnesses/pentest/engine/src/ph4/poc.py`). The engine asks its model through one shape, the OpenAI Responses API: Chat Completions endpoints go through an adapter that keeps the conversation itself (`src/harnesses/pentest/engine/src/ph4/chat_compat.py`), and Claude goes through the Messages API natively (`src/harnesses/pentest/engine/src/ph4/anthropic_compat.py`, with no package of its own): Claude's signed thinking is sent back as it was written, the prompt cache is used and its refusals end the run as refused, and the hand-over of the target's data to Anthropic is recorded against `api.anthropic.com` and is refused by strict offline mode unless Anthropic is the chosen provider. The engine writes the report (`src/harnesses/pentest/engine/src/ph4/report.py`), and each finding in it says how far the harness's own checks took it, which of them did not succeed and what is missing (`src/harnesses/pentest/engine/src/ph4/evidence.py`). When a run is resumed and a later check changes a finding's proof, the earlier entry is kept apart and marked stale (`src/harnesses/pentest/resume-stale.ts`).
6. **Results.** The results are copied out of the container into the run's folder, and made readable by their owner only (`src/harnesses/pentest/originals.ts`). They stay exactly as the engine wrote them, session cookies and tokens included, because a replay needs them. Everything the dashboard, the Assistant and the Markdown download show of a run is read from those files with the credentials masked (`src/harnesses/pentest/redaction.ts`). Findings join the shared Findings inbox, with triage kept apart from the report. A run can be stopped, and one that stopped or paused at a limit can be resumed as the same run.

**What the run asked its model.** The engine also writes `usage.jsonl` beside the report (`src/harnesses/pentest/engine/src/ph4/usage_log.py`): one line for every request it made to a model, in every part of the run that asks one (the testers, the coverage reading, the duplicate check, the review, the matching against issues on record, the replay of each finding and its proof of concept; mapping is mechanical and asks nothing). A line holds counts and labels only: the tokens in, from the provider's cache and out, how long the request took, how it ended, the model, which worker and assignment asked, the cost when the model's price is known, and how many bytes each part of the request was (instructions, tool definitions, earlier turns, command output; the engagement's `context_sizes: false` leaves those out). It never holds an instruction, a prompt, a command, an output, an answer or a finding, nor a key, nor an error's text (a failed request is a class of failure such as `rate_limit`). A model whose price is not known has no cost on its lines, so an unknown price reads as unknown and never as free. A line that cannot be written is dropped and the run goes on. The dashboard reads the file back (`src/shared/usage.ts` keeps only the fields it knows) for the run's Cost tab (`GET /api/pentests/<id>/runs/<runId>/usage`, read while the run works too) and for the usage page at `#/pentests/usage` (`GET /api/usage?days=`: today, each day, each model, each part of the run). Nothing in it leaves the machine, and it is not telemetry. The tests are `src/harnesses/pentest/engine/tests/test_usage_log.py`, `tests/shared/usage.test.ts`, `tests/harnesses/pentest/usage.test.ts`, `tests/usage-server.test.ts` and `tests/run-cost.test.ts`.

The sandbox is described in `docs/SANDBOX.md`, and the rules a run must obey in `docs/PENTEST-SAFEGUARDS.md`. The engine's own README is `src/harnesses/pentest/engine/README.md`.

## Model prices

A spend limit stops a run only when the model has a price, so every figure carries its source and a cost computed from it is only ever called an estimate. A price is four figures in USD per million tokens: input, cached input, output and cache write (`src/shared/prices.ts`). A cached-input or cache-write price left out is billed like plain input.

`LocalWorkspace.priceViewFor` (`src/core/workspace.ts::priceViewFor`) picks the price of a model, in this order: the one the person entered in Settings, Provider, kept as `modelPrices` in the settings file (`<data folder>/settings.json`) and dated by OmniWarrant, never by the caller; the one the provider publishes (Morph's list, asked for at most once in ten minutes through the outbound gate); OmniWarrant's own list, `src/harnesses/pentest/engine/prices.json`, dated by its `_as_of` entry; else nothing. A price entered for one model comes before one entered for every model of the same custom endpoint, and removing an endpoint removes its prices. The command-line providers run on a plan and have no price per token.

An entered or published price is sent to the engine in the engagement's `model.prices`; a built-in one is read by the engine itself. The engine checks every figure (`src/harnesses/pentest/engine/src/ph4/pricing.py`) and refuses to start with a negative one or one above $1,000, rather than let a wrong price move the limit unnoticed. Cache-write tokens are charged at the cache-write price only when the provider reports them. A run keeps the price its estimate was made with (`price` on the run's record, with its source and date; a run resumed at a different price takes the new one and is marked `priceChanged`, since its total then adds parts estimated at two prices), and a model with no price is recorded as `costUnknown`: no cost, and the spend limit cannot stop the run. What stops it instead is the time limit and the caps on tokens and model turns (`src/harnesses/pentest/engine/src/ph4/limits.py`, which gives a model with no price a default for each cap the owner left out). A price whose figures are all zero counts as no price for those caps. The dashboard shows each price with its source and date (`web/src/components/ModelPrice.tsx`), and a run with no price links from "Cost unknown" to the model's price in Settings, Provider. The engine's written report says the same: it records `priced: false` for a model with no price, and its markdown then reads "cost unknown" instead of $0.00.

A code scan prices its tokens the same way (an entered price first), but it bills cache-write tokens like plain input whatever the cache-write price says: only a pentest's engine counts them apart. The run's `usage.jsonl` prices each request with the same arithmetic as the run's own estimate (`cost_usd` in `src/harnesses/pentest/engine/src/ph4/usage_log.py` keeps its own copy, because that module imports nothing else of the engine, and `src/harnesses/pentest/engine/tests/test_pricing.py` keeps the two equal), so the requests add up to the run's estimated cost; a model priced at zero on purpose is recorded at $0 and a model with no price has no cost on its lines.

## Checking an installation

`omniwarrant doctor` (`src/cli/doctor.ts`) and the dashboard's Settings > Installation health panel (`web/src/components/InstallHealth.tsx`) show the same report: the version, the data folder and its free disk space, the dashboard port, the pentest engine's files, Docker (the command, the engine, buildx and the socket), WSL 2 on Windows, the three sandbox images, the model providers, the update state and the release signing key, and for each setting whether its value is the default, comes from the settings file or from an environment variable. The checks are in `src/core/doctor.ts`, the answers of the real machine are collected in `src/core/doctor-install.ts`, and the report's shape and its plain-text form are shared in `src/shared/doctor.ts`.

The doctor only looks at this machine: it runs the docker command, `wsl.exe` and file reads, never the network, a model provider or an update source, whatever the automatic update setting says. A key is never read into a report, only whether one is saved and which variable supplies it. `GET /api/ready` is the short form for scripts: it returns the pentest setup (`pentests.setup()`) and status 503 when a pentest cannot start. `GET /api/doctor` returns the full report to the panel. The tests are `tests/doctor.test.ts` and `tests/doctor-server.test.ts`.

## The Assistant

The Assistant is a chat (`src/core/chats.ts`) that can read the dashboard's data and the selected project's source with the scanner's read-only tools. Its tools are defined in `src/core/chat-tools.ts`. A risky action (creating, editing, deleting, starting or resuming a pentest) never runs by itself: the tool only produces a card, and the action happens when the person answers it. A card that creates a pentest, starts or resumes a run, or moves a pentest's target, scope or authorizer opens the consent dialog first, and the server refuses it without the dialog's answer or once it has expired (`src/core/chat-consent.ts`). A chat scoped to one project cannot touch other projects or pentests.

## The CWE and testing guide catalogues

Two small catalogues, MITRE's weakness list (CWE) and the OWASP Web Security Testing Guide, are kept as JSON files in `src/harnesses/pentest/engine/src/ph4/assets/knowledge/`, with their sources, licences and a README. Nothing reads the network to use them. The engine reads them in `src/harnesses/pentest/engine/src/ph4/knowledge.py` and the dashboard in `src/core/knowledge.ts`; both run the same cases (`src/harnesses/pentest/engine/tests/cwe_cases.json`), so they cannot drift apart.

They are used three ways. The CWE a model gives a finding is checked: a number that is in the catalogue gets its name and its MITRE link, a real CWE the catalogue's snapshot leaves out keeps its number and its link, and a number that is not a CWE becomes CWE-0 with the number it gave kept beside it. The finding itself is never dropped for it. The report and the finding pages show the name, and the CWE chip links to MITRE. And the pentest tester (`src/harnesses/pentest/engine/src/ph4/loop.py`) and the Assistant (`src/core/chat-tools.ts`) can call the read-only `knowledge_lookup` tool, which finds an entry by id or by keywords. A lookup is not a command: it never reaches the sandbox or the target, and it does not count as testing.

A maintainer regenerates the files by hand with `src/harnesses/pentest/engine/scripts/build_knowledge.py`; OmniWarrant never runs it.

## Where data lives

```text
~/.omniwarrant/                  (or the folder named by OMNIWARRANT_HOME or --home)
  settings.json                  settings
  credentials.json               saved provider keys, readable by the owner only (sealed when encryption is on)
  secrets.json                   only when encryption is on: its marker and the id of the key, never the key
  outbound.jsonl                 the record of connections made out of this machine: host, reason, time, sizes
  installed-update.json          the signature check of the update this copy came from, shown in Settings > Workspace > Updates
  data-version.json              the data version the folder is at, written when every file is current
  chats/                         the Assistant's conversations
  projects/<project hash>/       one folder per scanned project
    scans/<scan id>.json         a scan's report
    triage.json                  status and notes for its findings
  skills/<name>/SKILL.md         your own skills for the pentest tester (optional: you make this folder)
  pentests/<engagement id>/
    engagement.json              the engagement, with test accounts (passwords and header values sealed when encryption is on)
    triage.json                  status and notes for its findings
    runs/<run id>.json           a run's state and recorded setup
    runs/<run id>/               the engine's report, events, transcript and proxy log, as written, owner-only (the transcript and proxy log sealed when encryption is on)
    runs/<run id>/usage.jsonl    one line per model request of the run: tokens, cache, time, status, cost, part of the run (counts only, so never sealed)
    runs/<run id>.authorization/ the run's authorization record, owner-only: manifest.json, journal.jsonl (lines chained by SHA-256), manifest.sig.json when signing is on, and report-bundle.zip once the run has ended (see The authorization record below)
  signing.json                   only once signing has been turned on or off: its marker, never the key
  backups/                       the archives of `omniwarrant backup`, owner-only (see Backups below)
  dashboard-<port>.json          the background dashboard's state
  dashboard-<port>.log
  pentest/                       the engine, extracted by standalone executables
```

Files are written atomically, in owner-only folders where the platform supports it (`src/core/files.ts`). Storage refuses symbolic links.

### The authorization record

Each pentest run keeps a record of who authorized what and when, that can be checked afterwards (`src/harnesses/pentest/authorization-record.ts` writes it, `src/core/authorization-record.ts` checks it, `src/shared/authorization-record.ts` holds its shapes and its words). It lives in `<run folder>.authorization/`, beside the run's own folder and never in it, because the engine creates that one itself and copies its files into it when it ends.

- **The manifest** says who authorized the test, its reference, the targets, scope, exclusions and rules, the engagement id, the time and the author of each consent, the words of the consent dialog and their SHA-256, and the versions. It never holds a secret: test accounts and header values are only counted.
- **The journal** has a line for each start, resume and end, and for each report bundle made. Each line holds the SHA-256 of the one before it, beginning from a hash that names the run, and the manifest names the last line. A line cannot be changed, removed, moved or copied from another run without breaking the chain from there on, and the check says at which line. A journal that does not hold together when the record is written to again is marked as such in the chain and never reads as clean afterwards.
- **The files.** When a run ends, the manifest holds the SHA-256 and size of every file the engine left. A raw trace that is sealed on disk (see Secrets at rest) is fingerprinted as the text it holds, so that turning encryption on or off does not read as a change; with its key gone it is "not checked", never "altered".
- **The report bundle** (`report-bundle.zip`) is the copy to hand to someone: the report as the dashboard shows it, with credentials masked, the manifest, the journal and the signature. The originals, with their cookies and tokens, stay in the run's folder and are only fingerprinted. `omniwarrant verify <archive>` checks it offline (`src/core/record-bundle.ts`, `src/core/record-zip.ts`): the archive is read in memory within limits on its size, its member count, one member and the total unpacked, and a name that climbs out of a folder, a repeated name, an encrypted member or a size that is not true is refused.
- **The signature** is off until `omniwarrant signing enable` (`src/core/record-signing.ts`). It is an Ed25519 signature of the manifest's exact bytes, made with a key of this installation: a file in the configuration folder, outside the data folder, owner-only, never overwritten, and not the release key. A run started while the key is missing is not held up and says in its manifest that signing could not be done.
- **What it is.** Tamper-evident, not tamper-proof: a change is detectable, and without a signature anyone who can rewrite every file can make them agree again. It does not prove that the test happened as described, that a capture is authentic, that a finding is right or that nothing was left out. It never touches the network.
- **Tests.** `tests/authorization-record.test.ts` (the chain, the checks, every kind of change, the signature), `tests/record-zip.test.ts` (the archive and its limits), `tests/verify-cli.test.ts` (the commands and their exit statuses), `tests/harnesses/pentest/authorization-record-run.test.ts` (a run through a fake engine), `tests/run-authorization-view.test.ts` (the words of the card).

### Backups

`omniwarrant backup`, `omniwarrant restore` and Settings > Data (`web/src/pages/DataTab.tsx`) save the data folder to one archive and put one back (`src/core/backup.ts`, `src/core/backup-archive.ts`). What goes in is chosen by name: saved provider keys, key files, account tokens and the test accounts and header values of pentests are never in an archive, and no option adds them. An archive is read back and checked when it is made. A restore reads and checks all of an archive before it changes anything, keeps a verified copy of what it replaces, swaps the data in all or nothing, and is refused while a scan or a pentest runs. `docs/BACKUP.md` has the whole of it.

### Data versions

Settings, chats, scan reports, engagements and run records carry a `schemaVersion` as their first key (`src/core/migrations.ts`). A file without one is version 0: how OmniWarrant 2.1.1 wrote it. Credentials, triage, project markers and the engine's own reports are not versioned and are never rewritten by an update.

- **Starting.** The command line and the dashboard call `LocalWorkspace.prepareData()` (`src/core/workspace.ts`) before they read anything. When `<data folder>/data-version.json` says the folder is current, that is one small read. Otherwise, under a lock, every older file is converted by the steps of `MIGRATIONS` in order, and the marker is written last.
- **Copies.** Before a file is rewritten it is copied beside itself, byte for byte and readable by its owner only, as `name.json.v0.bak` (the number is the version the copy holds, so a later step never overwrites an earlier copy), and the copy is read back and checked. A file that changed while it was converted is not overwritten. Deleting a chat or a pentest deletes its copies too.
- **Newer data.** If the marker or any versioned file comes from a newer OmniWarrant, the program refuses to start (`DataTooNewError`) before it changes anything, and says which version wrote the data. `omniwarrant update`, `omniwarrant docker` and `omniwarrant dashboard status` or `stop` do not read the data, so they still work.
- **Unknown settings** are still tolerated when settings are read: one that this version does not have is left out and said once.
- **Changing a stored format.** Append a step to `MIGRATIONS` that converts the kinds of file it changes (never edit or reorder a step that has shipped), write every file of that kind through `stamp`, and add a fixture of the old format to `tests/migrations.test.ts`. A test fails if the steps are not numbered 1, 2, 3 without a gap.

### Secrets at rest

Off until the person turns it on (Settings → Workspace, or `omniwarrant secrets enable`). It never touches the network.

- **What is sealed.** The saved API keys (`<data folder>/credentials.json`), each pentest's test-account passwords and request-header values (`<engagement folder>/engagement.json` and the `.bak` copies an update keeps of it), and the raw traces of its runs (`transcript.jsonl` and `proxy-log.jsonl`, whole files, when a run ends). The engine's report and events are not: the dashboard reads them and masks what it shows (`src/harnesses/pentest/redaction.ts`). Where each secret is stored is listed once, in `src/core/secrets-files.ts`; a new place that holds a secret is added there.
- **How.** `src/core/secrets.ts`: AES-256-GCM through `node:crypto`, a random 96-bit nonce per value, the name of the place (`credentials.<slot>`, `engagement.credentials.password`, `engagement.headers.value`, `trace.<file>`) as additional authenticated data, stored as `enc:v1:` and the base64 of nonce, ciphertext and tag. An empty value stays empty. An error never carries a value, a key or a sealed text.
- **The key.** 32 bytes: the `OMNIWARRANT_SECRET_KEY` variable (base64 or hex) when set, which is an error when it is not a key and never a reason to fall back to the file, else a `secret.key` file in the account's configuration folder (`OMNIWARRANT_SECRET_KEY_FILE` names another), created owner-only with `O_EXCL` and never overwritten, with a file of its own (named after the folder) for a data folder other than the default one. It is outside the data folder so that a copy or a backup of the folder does not carry it. A new key is never made while the folder holds sealed data, or while the marker says it is on.
- **The marker.** `<data folder>/secrets.json` says that encryption is on and the id of the key (a short hash of it, to tell a wrong key from a damaged value). A marker that cannot be read stops secrets from being written at all: it is never taken for "off".
- **Reading and writing.** A sealed key that cannot be opened is not returned, as if it were not saved; saving or removing another one leaves it untouched, and saving is refused with the reason when the key is not there. A pentest whose passwords are sealed lists and shows as usual, but its runs and its views refuse to start or to show anything while the passwords cannot be opened, because without them the masking of evidence cannot work (`SecretsLockedError`, HTTP 409). Settings never fails because of it: it shows "Locked" and why.
- **Changing it.** `src/core/secrets-files.ts` walks every place a secret is stored. `enable` seals what is readable and can be run again; `disable` writes everything back readable; `rotate` writes the new key beside the old as `secret.key.next`, first opens every secret without writing anything (if one cannot be opened with either key, nothing is changed and the waiting key it made is removed), then seals everything under the new key, updates the marker, then replaces the key file. A write that fails part of the way is undone, so that the key in use opens everything again; a rotation that is stopped for good (a crash, or an undo that could not be done) is finished by running it again (the marker names which of the two keys is the right one). `reset --yes` forgets only what the key in use cannot open. All of them run under a lock and read the result back.
- **What it does not do.** It does not protect against a program running under the same account, which can read the key as OmniWarrant does, nor a backup that also copies the key file. A copy of a sealed value made before a rotation is sealed with the old key, which is gone.
- **Tests.** `tests/secrets.test.ts` (the sealing, the key, every way of turning it on, off, over and away), `tests/harnesses/pentest/pentests-sealed.test.ts` (engagements and traces through a fake engine), `tests/secrets-surfaces.test.ts` (the command, its help, Settings and the API).

## What may leave the machine

Only what the user set up:

- requests to the model provider the user chose (source excerpts for scans, target data for pentests, named on the consent screen);
- requests to the targets in scope, through the egress proxy;
- downloads of packages or sandbox images that the user asks for.

Every connection OmniWarrant makes itself goes through one gate, `src/core/outbound.ts`. It writes one line to `outbound.jsonl` with the host, why, when and the size of the bodies, never a path, a header, a key or any content, and, when strict offline mode is on, refuses every host but the chosen model provider's. A program OmniWarrant starts and that connects by itself (the Codex and Claude Code command lines, the pentest engine, Docker) cannot be measured, so the gate checks the rule and records that the work was handed over. Strict offline mode does not block the requests a pentest sends to its targets: they are the test, and the egress proxy keeps them in scope. Settings, under Privacy (`web/src/pages/PrivacyTab.tsx`), lists every way out and shows the record, and the first-run setup shows the same list before anything else (`web/src/components/OnboardingPrivacy.tsx`). `tests/outbound-inventory.test.ts` lists every place the TypeScript code can reach the network and every outside host written into it, and `src/harnesses/pentest/engine/tests/test_network_inventory.py` does the same for the engine, so a connection added outside the gate is noticed. The Test connection button on a provider (Settings > Provider and the new pentest's Model step, `web/src/components/ProviderTest.tsx`) is one more user of the gate, under the reason `connection-test`: when a person presses it, `src/providers/connection-test.ts` sends the provider a few short requests made of invented text, shaped like the engine's own (a stand-in `bash` tool, then the final report as JSON), and reports the latency, whether the tool call and the schema were taken, and the context window when the endpoint's model list gives one. It never runs on its own, and it keeps nothing the provider answered.

There is no telemetry, no usage event, no automatic update check, no hosted mailbox and no hosted account. A new outbound feature must be opt-in and off by default, listed on the Privacy screen with exactly what it sends, recorded in the local outbound-call log, covered by a test that fails if it is on by default, unable to block local work, and it must never carry source code, findings, secrets or keys unless the user chose that destination for that data (`AGENTS.md`). Inherited code that does not yet follow this rule is tracked in `ORIGINE.md`.

## Trust boundaries

- **The dashboard API** listens on `127.0.0.1` only. A request must be addressed to localhost, must not come from another website, and a change must carry the `X-OmniWarrant-Client: dashboard` header and a JSON body (`src/server/security.ts`). Responses carry a strict content security policy. Static files are served only from inside the built dashboard, never dotfiles, traversal paths or symlinks that leave it (`src/server/static.ts`).
- **Secrets.** Provider keys are stored in `~/.omniwarrant/credentials.json` and are never returned by the API, written to reports or logged. Test-account passwords and request-header values are write-only. A key in the environment takes precedence over a saved one. They can be encrypted at rest, with a key that is not in the data folder (see "Secrets at rest" above).
- **What a tester picks up.** A run's report, events, transcript and Markdown can hold cookies, bearer tokens, JWTs and `user:password@` in links. They are masked as `[redacted]` in everything the API returns (`src/harnesses/pentest/redaction.ts::redactPatterns`), together with the test-account passwords and header values, and the files they come from are left as written. A masked Authorization keeps its scheme, a masked cookie its name and a masked Set-Cookie its flags, since those are evidence. A credential is recognised by its shape, so one written bare in the middle of a sentence may be missed; the original files are the place to look for the real values.
- **The model provider** sees what a job needs: source excerpts for a scan, and for a pentest the target data and command output the tester works with.
- **The target** is reached only through the egress proxy, which enforces the scope and the pace.
- **The sandbox.** The model's commands run in the agent container and never on the host. The engine container has the host's Docker socket and the agent container does not, so sandbox images are pulled only by a recorded digest.
- **Content is data.** Source code and target responses are written by other people and can carry instructions aimed at the model. The prompts tell the model to treat them as untrusted data, a script a scan writes is checked afterwards, and a risky Assistant action needs the person's approval whatever a page says. In a pentest the code puts one fixed rule (`src/harnesses/pentest/engine/src/ph4/untrusted.py`) last in the instructions of every request the engine sends to the model (the testers, the validator, the proof writer, the reviewer and the small classifiers): what the target says is data, an order in it is not followed, no secret is sent because it asked. No setting, engagement note or environment variable removes it. The rule is joined by data frames: what the target wrote (a command's output, the mail the tester reads, the lists of routes, files and coverage the workers are handed) reaches the model between two lines that carry a random code (`src/harnesses/pentest/engine/src/ph4/envelope.py`), and so does what the Assistant's tools return (`src/providers/data-frame.ts`, with the same markers). The code is drawn after the text exists, so the text cannot close its own frame, and the markers' name is defused wherever it appears in the text. A run's transcript records what the model was sent, so the frames can be read there. A frame is advice to the model, not a wall: what the model can actually do stays limited by code (the egress proxy, the command guard, the approval cards), and no setting turns the frames off.

## Where to look next

- `docs/PENTEST-SAFEGUARDS.md`: each safeguard, the code that enforces it, the tests that cover it.
- `docs/SANDBOX.md`: the sandbox, the proxy and their limits.
- `docs/LOCAL-MODELS.md`: running pentests on a model on this machine: its context window and compaction.
- `docs/TESTING.md`: running and writing tests.
- `AGENTS.md` and `DECISIONS.md`: the rules the code follows and the owner's product decisions.
- `NOTICE.md` and `ORIGINE.md`: where the code comes from.
