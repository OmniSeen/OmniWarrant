# The pentest sandbox

A pentest tests a running web application from the outside, as an attacker would. Everything the model writes runs inside Docker, in a sandbox whose only exit is a proxy that allows the hosts in scope. Nothing the model writes ever runs on the host. This file describes what runs, how it is locked down, and where its limits are. The rules it implements are in `docs/PENTEST-SAFEGUARDS.md`. Paths are relative to the repository root.

OmniWarrant needs a running Docker, and it does not download or install Docker for you. When Docker is installed but stopped, the Pentests page can start it. On Windows, use Docker Desktop with the WSL 2 backend and Linux containers; the Pentests page starts Docker Desktop when it is installed but not running (`src/harnesses/pentest/docker.ts::start`), and `omniwarrant doctor` checks it and WSL 2. The README's "Docker Desktop and WSL 2 on Windows" says how to set it up.

## The three images

Each image is built from a Dockerfile in `src/harnesses/pentest/engine/docker/`.

| Image | Dockerfile | What it is |
|---|---|---|
| engine (`runner`) | `src/harnesses/pentest/engine/docker/runner.Dockerfile` | The Python engine itself, so the host needs no Python. It drives the other two containers through the host's Docker socket. |
| agent | `src/harnesses/pentest/engine/docker/agent.Dockerfile` | The sandbox the model's commands run in: a browser, an HTTP client, the tools below. |
| proxy | `src/harnesses/pentest/engine/docker/proxy.Dockerfile` | The egress proxy, `src/harnesses/pentest/engine/docker/egress_proxy.py`. |

The agent image holds bash, curl, jq, netcat, openssl, git and DNS tools, Python with `requests`, `pyjwt` and Playwright (with Chromium), sqlmap and jwt_tool (each pinned to an exact commit), ffuf (pinned by version and by the SHA-256 of its archive) and discovery wordlists (pinned by commit, each with a recorded SHA-256). Pinning means a rebuild gives the same tools and a changed upstream cannot slip in; "Pinned builds" below says exactly what is pinned and what is not. `rules.scanners` tells the tester whether it may use fuzzers and scanners such as ffuf and sqlmap.

## What runs for one pentest

```text
  host: OmniWarrant (src/harnesses/pentest/runner.ts)
    |
    |  docker create/start, with the Docker socket mounted
    v
  engine container ---- docker socket ----+
    |                                     |
    |  starts, labelled ph4.job=<job>     |
    v                                     v
  proxy container  <--- internal network (no gateway) ---  agent container
    |  default network                                       (the model's shell)
    v
  hosts in the engagement's scope only
```

- The **engine container** holds the engagement and the model key (copied in with `docker cp`, deleted from the host's scratch folder before the run starts). It calls the model provider and gives the agent one shell tool. It is the one container that holds the Docker socket, so it is started hardened (see the next section).
- The **proxy container** is on the default network, which gives it a way out, and on the internal network, where the agent can reach it as `proxy`.
- The **agent container** is on the internal network only. That network is created with `--internal`, so it has no route out. Its HTTP and HTTPS proxy settings point at the proxy and nothing is excluded from them.

## The engine container

`src/harnesses/pentest/hardening.ts` holds the flags `src/harnesses/pentest/runner.ts` creates it with. It is the most sensitive of the three, because the Docker socket it holds is equivalent to root on the host, so it gets everything that does not stop it from working:

- all Linux capabilities dropped (`--cap-drop ALL`) and `no-new-privileges`;
- a 2 GB memory limit with no swap (`--memory-swap` equal to `--memory`), and a limit of 4096 processes and threads. The numbers are sized for the engine and its Docker clients, not for the model's commands, which run in the agent container. Each command the engine runs is a Docker command-line process with a dozen threads or more, and up to 8 workers run 4 commands at once, so a lower limit could stop a busy run; a higher one would no longer stop a runaway engine.

The root filesystem stays writable on purpose: the engagement goes in and the results come out with `docker cp`, which cannot write into a read-only container. The engine runs as root in its container because the socket belongs to root, or to a group whose number differs from one machine to the next; with every capability dropped, that root cannot override file permissions, mount or load anything.

Docker can drop a limit its kernel does not support without failing, so the flags are not taken on trust. Right after the container is created, OmniWarrant reads its settings back with `docker inspect`. When the capabilities, the privilege setting, the memory limit or the process limit is not there, it removes the container and refuses to run. The engagement and the model key are copied in only after that check passes, so a refused run has put nothing into the container and sent nothing to the target. Nothing in the app, the settings or the environment turns these flags off.

The Pentests page shows a "Hardened engine" line while Docker is ready. `docker inspect omniwarrant-pentest-<job id>` shows the same settings while a run is on.

## The agent container

`src/harnesses/pentest/engine/src/ph4/sandbox.py` starts it with:

- a read-only root filesystem, and small writable in-memory folders for `/tmp`, `/work` and the agent's home;
- all Linux capabilities dropped and `no-new-privileges`;
- an unprivileged user (uid 10001), a 4 GB memory cap with no swap and a limit on the number of processes;
- an init process (`--init`), so processes a command leaves behind are reaped instead of piling up against the process limit;
- a ceiling of four CPUs, lowered to the number Docker's machine has, because Docker refuses a ceiling above that and a small machine (Colima starts with two CPUs) must still work. `/tmp` is not mounted `noexec`: Chromium and sqlmap have not been tried with it;
- no host mounts, no Docker socket and no privileged mode.

`Sandbox.describe` reads these settings back from Docker, and the run's report keeps them, with the container runtime it ran under, so a run shows what it ran under. Recording is not checking: the next section is the check.

## The isolation check

Right after the sandbox starts, and before anything is written into it or sent through it, the engine reads the running containers back from Docker and judges them (`src/harnesses/pentest/engine/src/ph4/isolation.py`, asked for by `check_isolation` in `src/harnesses/pentest/engine/src/ph4/pentest.py`, answered by `Sandbox.verify_isolation`). The run goes on only if every check holds.

| Group | What must hold |
|---|---|
| Privileges | The agent is not privileged, has no capability (all dropped, none added), cannot gain privileges, keeps seccomp, AppArmor and SELinux on, runs as an unprivileged user and group, has a read-only root, and shares no process, IPC, UTS or user namespace with the host. |
| Mounts | No host folder, volume, device or Docker socket is mounted into the agent. A tmpfs is memory and is fine. |
| Network | The run's network is internal. The agent is on it and on nothing else, publishes no port, and the proxy is the only other member. Inside the agent, the routing tables hold no default route. |
| Exit | Every proxy setting of the agent points at the proxy and nothing is excluded from them, and the proxy answers to the name `proxy` on that network. |
| Egress proxy | The proxy is unprivileged, read-only, without capabilities or host mounts, and was started with this engagement's scope, pace, engagement id and exclusions. |

It fails closed. A check that cannot be made counts as failed: a field Docker did not report, a value of an unexpected type, a container that cannot be inspected, a routing table that cannot be read, a Docker that does not answer within thirty seconds. A result with no check in it is never "verified", and a sandbox that offers no way to be looked at is refused. A refused run ends as failed, says which checks were not met and what was found, and has sent nothing to the target. The check sends no packet: it reads Docker's description of the containers and, inside the agent, its routing tables.

The run's report keeps every check with what was found (`isolation` in `<run folder>/report.json`, and an `isolation` event while the run is going). The dashboard shows it on the run's Overview as "Sandbox isolation", and the Markdown report has an "Isolation" line.

Two tests keep it honest. The ordinary suite judges what a fake docker reports, built from the flags `start()` really passes, so a flag taken out of `start()` fails a test. The end-to-end test asks a real Docker, weakens the sandbox on purpose (a privileged agent, a mounted folder, a network that is not internal) and checks that each is refused. It lives outside the suite, in `src/harnesses/pentest/engine/e2e/test_sandbox_isolation.py`, and `.github/workflows/sandbox-isolation.yml` runs it on every change to the sandbox and once a week.

## A stronger runtime for the agent (optional)

By default the agent runs under Docker's own runtime. To put a stronger one under the model's commands, such as gVisor's `runsc`, register it with Docker and start OmniWarrant with `OMNIWARRANT_SANDBOX_RUNTIME` set to its name. It is off unless you set it, it sends nothing anywhere, and it can only add isolation: every other flag stays.

- The dashboard hands the name to the engine (as `PH4_SANDBOX_RUNTIME`), which checks that Docker has a runtime of that name before it creates anything. When Docker does not, or the name is not a runtime's name, the run stops with a message that says so, and nothing is started or sent. The name is never ignored, so a typo cannot leave the sandbox on the default.
- Only the agent runs under it. The proxy stays on Docker's own runtime, because it resolves the targets' names and runs no model code.
- Docker's name lookup between containers is reported not to answer under some runtimes, gVisor among them, so the agent is given the proxy's address instead of finding it by name. If the sandbox still cannot reach its proxy, the run stops with a message that names the variable.
- The Pentests page shows the runtime next to "Hardened engine", or says that the name is not valid.
- This has not been tried with gVisor, or with Chromium and sqlmap under it. If the browser or a tool fails under the runtime, unset the variable.

## The proxy

`src/harnesses/pentest/engine/docker/egress_proxy.py` is the only way out. It is also read-only, drops all capabilities and runs as an unprivileged user (uid 10002), with a small memory and process cap, no swap, a one-CPU ceiling and an init process. It is configured with environment variables: the allowed hosts, the excluded hosts, the rate, the engagement id, the local-name rewrites and, when the person looked the hosts up in the consent dialog, the addresses they were shown (`CONSENT_ADDRESSES`). That last one can only make the proxy stricter: see "Scope and pacing" in `docs/PENTEST-SAFEGUARDS.md`.

- **Scope.** A request to a host that is not in the allowlist gets a 403 before anything is sent. An entry can be a host, `host:port`, or `*.example.com`.
- **Exclusions.** What the owner excluded (`DENY_HOSTS`: hosts, `*.example.com`, addresses, ranges, each with an optional port) is refused before the allowlist is looked at, so a request that matches both is refused, and again on every address a name resolves to: one excluded address refuses the whole name. The proxy does not start when an entry cannot be read. It matches a name by its text, and inside an HTTPS tunnel it sees only the host and port in the CONNECT line, so an excluded name that shares an address with an allowed one is stopped only if that address is listed too.
- **Refusal or failure.** The scope, the owner's exclusions and the address rules refuse with a 403 ("blocked by the engagement scope"). A name in scope that does not resolve, or a host that does not accept the connection, gets a 502: it is the network failing, not the scope, and the agent is told so in a short fixed sentence that names nothing of the network behind the proxy. Nothing is opened for a name that does not resolve.
- **DNS.** A name is resolved in the proxy, and the connection goes to an address that was checked. A name that first resolved to a public address may not later resolve to a private, loopback, shared (`100.64.0.0/10`, which carrier-grade NAT and many VPNs use), link-local or reserved one. A name allowed only through a wildcard never reaches an internal address, except a local-only name (one that ends in `.localhost`, `.local`, `.lan`, `.internal` or `.home.arpa`; see "Targets on your machine"), and the consent dialog says which wildcards that concerns. The proxy keeps its own written list of what is internal (`INTERNAL_RANGES`) instead of trusting the Python in its image, which calls `100.64.0.0/10`, Alibaba's `100.100.100.200` and Azure's `168.63.129.16` public.
- **Never opened.** Cloud metadata addresses and the proxy's own are never connected to, whatever the scope says: the link-local range `169.254.0.0/16` (where AWS, Google Cloud, Azure and others answer), Azure's `168.63.129.16`, Alibaba's `100.100.100.200`, `192.0.0.192`, the AWS and Google Cloud IPv6 metadata addresses, the IPv6 link-local range, `0.0.0.0` and `::` (`NEVER_OPENED`). Naming such a host in the scope does not open it, and neither does a local-only name or a name rewritten to the Docker host: one such address among a name's answers refuses the name. An IPv6 address that carries an IPv4 one (IPv4-mapped, NAT64, 6to4) is judged as the address it carries, and is never better than internal.
- **Pacing.** A token bucket spaces requests evenly. Inside an HTTPS tunnel the proxy cannot see requests, so each burst of data counts as one. A tunnel that is recorded (below) carries one request and counts as one.
- **Marker.** On plain HTTP the proxy sets `X-OmniWarrant-Engagement` and replaces any value the agent set. It also replaces the agent's `Host` header, so a shared server cannot be asked for another site. That holds only if a server reads the request the way the proxy does, so a head that a server could read differently is refused with a 400 and nothing of it is sent: a line that ends at a bare CR or LF, a header folded onto the one before it, a space before a colon, a version other than `HTTP/1.0` or `HTTP/1.1`, an address whose port or brackets cannot be read (`head_problem`). The proxy writes one request per connection and asks the server to close it after the answer (`Connection: close`); it does not read the agent's bytes after the end of that request, it passes them on, so a server that ignores `Connection: close` could read a second, unmarked request that the agent pipelined behind the first.
- **Recording.** The engine starts the proxy with `CAPTURE=1`, and the proxy writes down every exchange it can read as one `exchange` line: the time, the identity (`anonymous`, or `credential:` and eight hex digits of a hash only this run can make), the method and URL, the headers both ways, each body cut to a preview with the SHA-256 of the whole body, the status and how long it took. Credentials are hidden before the line leaves the proxy (an `Authorization` or `Cookie` value, a token, key or password in a header, a query string, a JSON or form body, a JWT), and the engine copies these lines to `exchanges.jsonl` in the run's folder, beside `proxy-log.jsonl`. Plain HTTP is recorded as it crosses. HTTPS is read only when the run has its own certificate authority: the proxy makes one when it starts, with the Python standard library alone (`src/harnesses/pentest/engine/docker/run_ca.py`: nothing is added to the proxy's image), and tests it with a handshake of its own. Its private key stays in the proxy's memory, and the proxy's container is removed with the run. The engine puts the public certificate in the agent's sandbox only (`/tmp/ph4`, which is memory), reads it back there with `openssl`, adds it to a copy of the sandbox's own trust list for curl, Python and ffuf, and only then creates the file in the proxy's memory that tells it to read HTTPS (`src/harnesses/pentest/engine/src/ph4/https_capture.py`). The headless browser does not use that list: the tester is told to open it with `ignore_https_errors=True`. A tunnel is read after every check the proxy always made, and carries one request: the client's next request is a new tunnel that is checked, paced and marked again. Whatever cannot be read is a plain tunnel, as it always was, and the log has a `tunnel` line with a `reason_code`: the client did not start TLS (`not_tls`) or waited for the server to speak (`no_client_data`), the target's certificate does not check (`upstream_certificate`; its client then sees that certificate itself, unless the engagement says the certificate is expected not to check, in which case the exchange is recorded and says it was not checked), the target did not take a TLS handshake (`upstream_tls`), or the client did not take the run's TLS handshake: it did not accept the certificate (`client_rejected`, a pinned certificate for one) or its handshake could not be answered (`bad_tls`, an old protocol for one). That connection fails, and later connections to the host are tunnels (`remembered`), so a tool that probes the target's own TLS can do it on the second try. If the proxy's own test fails, or the sandbox cannot install the certificate, nothing of HTTPS is read, plain HTTP is still recorded, and the run's report says why (the run page shows it as "HTTPS" under Testing and traffic). A TLS-wrapped protocol that is not HTTP cannot be recorded, and the certificate and TLS version a tool sees from the sandbox are the proxy's, not the target's: the record keeps the target's (`tls`), and the tester is told not to report a certificate or protocol finding from inside the sandbox.
- **Log.** Every decision is one JSON line, with its time. `allowed` (a connection was made) and `closed` (it ended, with the bytes that crossed each way and how long it lasted) belong to one request and share its `id` (the number counts from 1 each time a proxy starts); `blocked` is a refusal (403), `upstream_error` a failure of the network (502) and `rejected` a request that is not well-formed HTTP (400: it has an `id`, a `status` and one fixed `reason`, and no host, because it was not read that far). Every other request line has the `protocol` (`http`, or `https-connect` for a tunnel whose content the proxy cannot see), and an allowed one the `resolved_ip` it connected to. A line that did not go through has a `reason_code`: `out_of_scope` (the host or port is not in the scope, or the request named no host), `denied` (the owner excluded it; the line names the entry that matched), `internal_address` (the name resolves to an address it may not reach; the line names it), `dns_failed` or `upstream`. A name refused because of its address also says why in plain words, and a host outside the scope has no words: that is how readers tell it from the others. The text of a network error is never written, because it can name machines behind the proxy: the line holds one of a few fixed phrases. A reader ignores the decisions and fields it does not know, and a log from before these fields is read as it always was.
- **Where the log goes.** The engine writes the log to `proxy-log.jsonl` in the run's folder while the run works (it follows the proxy container's output), and adds what that missed from the proxy's whole log when the run ends. It does the same when the run fails or is stopped, before the sandbox is removed, so a run that did not finish keeps the record of what it sent. A run that failed before its sandbox was up has no log, and the file is not made to say that nothing was sent. The run's report lists each blocked host beside its reason (the run page shows them under Testing and traffic), and an opened host on the Assets tab lists the addresses it connected to, why requests were refused or could not be completed, and how much data went through.
- **Capture of a proof of concept's requests.** The engine runs a finding's proof-of-concept script twice and keeps the requests the script really sent, so that a reader can check them against what the report quotes. It runs the script with its proxy credentials set to a label (`http://<label>:capture@proxy:3128`, a new random label for each run of the script). The proxy reads the label and drops it before the request leaves; a request that carries one is let through, marked, paced, excluded or refused exactly like any other, and the label decides nothing. When the request ends the proxy writes one more line, to its standard error and not to the log above, so `proxy-log.jsonl` stays small: for a plain HTTP request, the head it sent upstream (the marker included), the first 32 KB of the body and the first 96 KB of the response; for an HTTPS tunnel, its host, port and sizes only, because nothing inside a tunnel is visible. At most 60 requests are kept for one label. The engine reads those lines back (`src/harnesses/pentest/engine/src/ph4/exchanges.py`) when the script has been proven, masks the credentials, cuts the bodies at 32 KB, decodes a compressed or chunked body, and writes `<run folder>/evidence/<exchange id>/request.http`, `<run folder>/evidence/<exchange id>/response.http` and `<run folder>/evidence/<exchange id>/manifest.json` (which holds the SHA-256 of the other two). A proven finding links one to five of them, with the role `baseline`, `proof` or `control`; a link to an exchange that is not in the folder is refused. The sandbox of a remote service has no such proxy and captures nothing. HTTPS content needs a certificate authority inside the sandbox, which OmniWarrant does not run: a proof of concept that used HTTPS links nothing, and its finding says how many HTTPS connections it could not read.

## HTTPS and the traffic marker

The proxy cannot add a header inside an HTTPS tunnel, so before anything is sent the engine configures the sandbox's own clients (`src/harnesses/pentest/engine/src/ph4/marker.py`): curl, ffuf and Python's HTTP client, which sqlmap, jwt_tool and the mapping probe use, and every browser context Playwright opens. It reads the result back, and if the sandbox cannot be marked the run stops before it sends a single request. A tool added to the image must be marked the same way.

## The browser guide

Besides the test checklist, the engine places a short guide in the sandbox at `/tmp/ph4/browser.md` (the file is `src/harnesses/pentest/engine/src/ph4/assets/browser.md`) and tells the tester where it is. The tester reads it when it wants a browser, so a run that never opens one pays for a single sentence. The guide covers one saved session per account (Playwright's storage state, kept in the sandbox), reading a page as text before acting on it, waiting for the network, a screenshot as proof, no stealth options, and stopping at a CAPTCHA or a login code the tester cannot get. It is advice and enforces nothing: the marker, the scope and the pacing come from the sandbox, as described above. A screenshot stays in the sandbox and is deleted with it when the run ends, so the guide has the tester quote what the page shows in the finding's evidence.

## Skills

A skill is a short written procedure the tester loads when it needs one: a folder with a file named SKILL.md in it (a name, a description and, when it has one, a license, then the instructions). The platform ships one for each family of weakness the workers take (access control, injection, authentication and sessions, server-side requests and files, client side, business logic, information exposure) under `src/harnesses/pentest/engine/src/ph4/assets/skills/`, each listing what to try and, for every item, what proves the weakness. The api playbook (`src/harnesses/pentest/engine/src/ph4/playbooks.py`) is a shipped skill too, named api-security: the same text the tester can also read as a file in the sandbox. The reader, the `skill` tool and the index are `src/harnesses/pentest/engine/src/ph4/skills.py`.

The tester's instructions name the skills (at most 1,200 characters of names, then "+N more") and say to load the one that matches before looking for a class of weakness. It loads one with the `skill` tool and the answer is the skill's text. The tool's definition lists every skill by name too: the platform's own with a one-line description, and each of yours by its name alone, marked as the owner's and not reviewed. A worker of a run with several is also told which skill is its family's (`src/harnesses/pentest/engine/src/ph4/swarm.py`). Each load is a line in the activity, "Skill loaded", with where the skill came from (what the tester asked for is not shown there). What the tester wrote in the tool's `arguments` comes back to it as one quoted line of data, never as instructions.

A skill is text and nothing more. It comes back as a tool result, so it sits beneath the rules of engagement and the rule about untrusted content, which stay in the instructions; it adds no tool, no command and no permission; and each answer says, before the skill's own words, that the rules of engagement, the traffic marker, the command guard and the egress proxy apply to everything the tester does after reading it. The scope, the marker, the pacing and the guard are enforced by the sandbox and its proxy, so no skill, shipped or the owner's, can widen or remove them. Before it loads a skill, the tester has only its name (at most 64 lower case letters, digits and single hyphens), in its instructions and in the tool's listing, and for a shipped skill the description the audit has read. The description of one of yours is not in the tool's definition, because that definition is read as part of the tester's own instructions, with no header that says whose words they are. It comes with the skill's text, in the answer, beneath the header that says the skill comes from your folder, has not been reviewed and changes no rule. So name a skill for what it is for: the name is what the tester chooses by. The validator and the proof writer have no `skill` tool. Nothing is carried over after a context compaction: a tester that has lost a skill loads it again.

You can add skills of your own as folders under `~/.omniwarrant/skills/` (`<name>/SKILL.md`, the name in the file being the folder's name in lower case letters, digits and single hyphens; text files ending in .md or .txt beside it, with plain names (letters, digits, dots, hyphens and underscores), may be pointed at as `${SKILL_DIR}/references/notes.md`, which the engine puts in the sandbox). The dashboard reads that folder when a run starts and hands it to the engine with the run, the way the app's source code goes. What it takes is limited and checked:

- A link, or on Windows a junction, is never followed, whether it is the folder, a skill's folder or a file in it, so a skill cannot hand the model a file from somewhere else on your machine. A skill that is left out is named on the run's record with its reason, and the others load.
- A skill of yours cannot take the name of a shipped one, and the shipped ones are read first and are never replaced. At most 64 skills, 32 KiB for the SKILL.md, 64 KiB for any other file, 16 other files for a skill, 4 MiB in all; the text must be UTF-8 with no invisible or control character (a byte order mark at the very start of a file, which some Windows programs add, is dropped; one anywhere else is refused).
- The platform does not review your skills. They have the standing of the notes you can add to a pentest's rules: text you wrote that the tester reads under the rules of engagement. The name of each skill is sent to the model provider you chose with every run, since it is in the tester's instructions; the description and the text of a skill are sent only when the tester loads that skill.
- A backup (Settings, Data) does not hold this folder, since a backup takes only what its list names. Copy it yourself to keep your skills.

**Tests**

- `src/harnesses/pentest/engine/tests/test_skills.py::test_a_skill_is_text_beneath_the_instructions_and_never_part_of_them`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_a_folder_that_stands_in_for_another_place_is_never_followed`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_a_skill_of_the_owner_cannot_take_the_name_of_a_shipped_one`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_the_description_of_a_skill_of_the_owner_is_not_in_the_definition_of_the_tool`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_the_description_of_a_hostile_skill_reaches_the_tester_only_as_a_tool_result_and_never_with_the_instructions_or_the_tools`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_the_description_of_an_owners_skill_is_in_no_instructions_and_no_tool_definition_of_a_whole_run`
- `src/harnesses/pentest/engine/tests/test_skills.py::test_each_worker_is_told_to_load_the_skill_of_its_family_first`
- `tests/harnesses/pentest/owner-skills.test.ts::a folder that is a link, or a junction on Windows, is not followed, and what it points at is never read`

## Human checks

After the marker, and before the command guard is attached, the engine sets up a probe for human checks (`src/harnesses/pentest/engine/src/ph4/human_checks.py`): a small Python module in the sandbox user's site packages that every Python process loads, as the marker's does. It adds a page-side script to every browser context Playwright opens; the script reports a CAPTCHA, a code prompt or a two-factor step to a file in the sandbox (`/tmp/ph4/human-checks.jsonl`), and the engine reads that file after the commands that may have used a browser. It reads pages and writes that one file: it sends nothing, never clicks or types, and never solves or skips a check. If the sandbox cannot take it, the run starts anyway and its report says so. See "Human checks are never passed" in `docs/PENTEST-SAFEGUARDS.md`.

## Targets on your machine

When the target is on this machine (`localhost`, `127.0.0.1`, `::1` or `host.docker.internal`), the proxy rewrites those names to the Docker host gateway (`host.docker.internal`) and treats them as internal by design. For every other name, an internal address is refused, except for a host the engagement names itself or a local-only name that was internal from its first lookup: a staging box on the local network, or a host behind a VPN in `100.64.0.0/10`. Cloud metadata is not reachable this way, by any name.

## Data in and out

- **Secrets.** The model key and the test-account passwords go into the engine container as files and are removed from the host's scratch folder before the run starts. They are never written to a run's record.
- **Source code.** When the owner gives a folder of the application's source, OmniWarrant copies the same files a code scan reads (secrets, dependencies, build output and ignored files stay out) into the sandbox under `/work/source`, for the tester to read. Only regular files are copied.
- **Results.** The engine's report, events, transcript and proxy log are copied out of the container when it ends. If that copy fails, the container is kept so the results can be recovered, and the run says so. They are kept as written (they can hold the cookies and tokens the tester used, which a replay needs), owner-only; what OmniWarrant shows of them has those credentials masked.

## Where the images come from

Each image is tagged with a hash of the files it is built from (`src/harnesses/pentest/images.ts`), so a new OmniWarrant version gets new images and an unchanged one reuses what it has. Prebuilt images are pulled only by a recorded digest (`src/harnesses/pentest/engine/image-digests.json`), never by a tag, because a tag can be overwritten and the engine image is started with the Docker socket. An image with no recorded digest, or a machine that cannot pull, builds the image locally instead.

The address OmniWarrant asks Docker for is the registry in `src/shared/identity.ts`, the image's name and `@` its digest (`src/harnesses/pentest/images.ts::pullReference`). The tag is computed from the files of the installed engine, and the package keeps every file that a tag depends on (the filter in `scripts/build.ts`, held by `tests/harnesses/pentest/engine-package.test.ts`), so an install finds the digest that was recorded for the version it is.

While the images are prepared, the progress reported says `Downloading the <image>` for an image that is pulled, and `Building the <image>: step 3 of 9` for one that is built. It says `Verified the <image>` for each one (it shows in the run's Progress list when a run starts the preparation): for a pulled image, that it matches the digest recorded with this version; for a built one, that its Dockerfile passes the reading described below. If a Dockerfile does not pass, the image is still built and the progress says `Warning: ...` with the first problem instead, so "verified" is never said of a file that is not pinned. An image that is already on the machine is not prepared again, and says nothing.

When Docker cannot download an image that has a recorded digest, the preparation does not switch to a build in silence: it says `Could not download the <image>`, adds in a few words why when Docker's message says so plainly (the registry refused it, so the package may still be private; the registry has no image with that digest; the registry could not be reached), and builds the image on the machine. Docker's own message is not repeated, since it names the registry and the image.

## Pinned builds

A rebuild must give the same images, and a changed upstream must not be able to slip into the sandbox, whether the image is pulled or built on the machine. These are the pins:

- **Base images.** Every `FROM` in `src/harnesses/pentest/engine/docker/` is written `name:tag@sha256:<digest>`: the Python base of all three images, and Docker's own image of the Docker client (`docker:27.5.1-cli`), from which the engine image copies the client instead of downloading it. The registry checks what it sends against the digest. The tag stays beside the digest so a person can see which release it is.
- **ffuf.** `src/harnesses/pentest/engine/docker/agent.Dockerfile` records the SHA-256 of each architecture's release archive. The archive is downloaded to a file, checked, and only then unpacked.
- **Wordlists.** `src/harnesses/pentest/engine/docker/wordlists.json` lists each SecLists file with its address at a commit (never a branch), its SHA-256 and its number of lines.
- **The downloader.** `src/harnesses/pentest/engine/docker/fetch_verified.py` fetches the ffuf archive and the wordlists. It takes plain https addresses only, refuses a file whose SHA-256 (or line count) is not the recorded one, and leaves nothing behind when it refuses: the build stops, and a wordlist is put in place only when every list passed.
- **sqlmap and jwt_tool.** Each is fetched at a full commit, and the build checks that it got that commit.

Not covered: the Debian and Python packages the agent image installs, and the browser Playwright downloads. They come with their package managers' own checks and version ranges.

`src/harnesses/pentest/image-pins.ts::dockerfileProblems` reads a Dockerfile for these rules, and the tests hold the repository to them: `tests/harnesses/pentest/image-pins.test.ts` (every `FROM`, `COPY --from` and `# syntax` is pinned, no raw `curl` or `wget` download, the tools stay pinned, and an image's tag follows every file its Dockerfile copies in, so a change to one is built) and `src/harnesses/pentest/engine/tests/test_fetch_verified.py` (a file is kept only when it is the recorded one, and the shipped manifest is well formed).

### Moving a pin

The checks above fail until each part of a change agrees, which is the point. Nothing here is automatic, so a pin is moved by a person who has looked at what changed:

- **The Python base.** Read the new digest from the registry, for example `docker buildx imagetools inspect python:3.12-slim-bookworm`, and write it with its tag in all three Dockerfiles (a test fails when they differ). Do the same for `docker:27.5.1-cli` in `src/harnesses/pentest/engine/docker/runner.Dockerfile`, or change the version in the tag and the digest together.
- **ffuf.** Change `FFUF_VERSION` and both `FFUF_SHA256_*` values together. The release publishes a checksum list; compare it with the `sha256sum` of the archives you downloaded.
- **A wordlist.** Change the commit in every address and in `commit`, then each list's `sha256` (`sha256sum` of the file) and `lines` (`grep -c ''`, which counts a last line without a newline). The build fails on any value that is wrong.

### Releasing the digests

Prebuilt images are pulled only by a digest recorded in `src/harnesses/pentest/engine/image-digests.json`. With no registry in `src/shared/identity.ts` (`IMAGE_REGISTRY`) nothing is published, that file stays `{}`, and every image is built on the machine that uses it. When OmniWarrant publishes images, this is the order. The owner does the first, third and fourth steps, and the workflow does the others:

1. **The owner sets the registry** in `src/shared/identity.ts`: `ghcr.io/<owner>`, the owner of the repository the workflow runs in. The workflow's token can publish only packages of its own owner, so the publishing job stops at once, with the reason, when the registry is on another host or under another name (`scripts/image-publish.ts::registryPlan`).
2. **The images are published.** The "Pentest sandbox images" workflow, `.github/workflows/pentest-images.yml`, runs when a change to the engine reaches `main`, or by hand on `main`. For each image that is not published yet it builds amd64 and arm64 and pushes the result with a provenance record and a component list (SBOM) attached. A commit that only records the digests does not start it. Then it writes each image's digest, in the format of `src/harnesses/pentest/engine/image-digests.json`, to its job summary and to the `image-digests` artifact, and checks two things before it keeps the artifact: that the file holds a digest for every image of this commit (`scripts/check-image-digests.ts`), and that every image can be downloaded **by that digest without signing in** (`scripts/image-publish.ts anonymous`).
3. **The package is made public, once.** A package that GitHub's registry has just created is private, and only its owner can change that: on GitHub, the owner's packages, each of the three, Package settings, Danger Zone, Change visibility. Until then the last check fails and says so, because an install could not download the image and every pentest would build it. After changing it, run the workflow again by hand: the images are already published, so only the digests and the checks run again.
4. **The digests are recorded and committed.** Download the `image-digests` artifact of the run of the commit being released and run `bun scripts/image-publish.ts record <the file>`. It writes `src/harnesses/pentest/engine/image-digests.json` with the digest of each image of these sources and nothing else (a digest left over from an older version is dropped), and refuses a file that lacks one. The file is not an input of any image, so committing it changes no tag.
5. **The release is checked.** `bun run release:check` lists every image of these sources that has no digest, and the release workflow's first job runs the same check, so a release that publishes images cannot be cut without them. With no registry it asks for nothing. The tests of a release run on the tagged commit and fail the same way (`tests/harnesses/pentest/image-release.test.ts`); they are not asked in a pull request, because the digests exist only once the images are published from `main`.

The provenance record says which commit and which build steps made an image, with the base images it started from (they are pinned by digest, above). The component list names what is installed in it. Both are attached to the image index that the digest names, so the digest in the repository covers them. To read them:

```sh
docker buildx imagetools inspect <registry>/omniwarrant-pentest-runner@<digest> --format '{{ json .Provenance }}'
docker buildx imagetools inspect <registry>/omniwarrant-pentest-runner@<digest> --format '{{ json .SBOM }}'
```

Not covered: these records are made by the builder and are not signed by GitHub, so they tell what the build said and not who ran it (the digest in the repository is what ties an install to them). The BuildKit builder and the scanner that writes the component list are images that Docker fetches by a moving tag when the job runs; this repository does not pin them. The images are published by the repository's own workflow, so what is trusted is that workflow and the people who can change it, as for a release (`docs/RELEASING.md`).

## Cleanup

Each run's containers and network carry the label `ph4.job=<job id>`. The engine removes them when it ends. When a run is stopped or killed, OmniWarrant removes whatever is left (`removeLeftovers` in `src/harnesses/pentest/runner.ts`), and only the containers its own data folder started.

## Limits

- The engine container has the host's Docker socket, so it can control Docker on the host. The agent never sees that socket. Hardening the engine's container limits what a fault in the engine can do besides that; it does not make the socket safe. A filter between the engine and the socket, letting through only the calls a run needs (create, start, exec, inspect, remove, network) with the options it expects, would stop a compromised engine from asking Docker for a privileged container or a host mount. It is not built yet.
- The proxy marks and paces what it can see. It cannot see inside HTTPS, so there the marker comes from the sandbox's clients and the rate is per burst of data.
- A request built by hand over a raw socket to an HTTPS target is not marked by anything but the tester's own care.
- The requests kept as evidence are the plain HTTP ones. A request over HTTPS is counted and never linked, so a target served only over HTTPS has findings with no linked traffic until the content of a tunnel can be read. The stored files are the exchange as OmniWarrant writes it (masked, capped, with a compressed or chunked body decoded), not a byte-exact copy of what crossed the wire. Bodies can still hold the target's own personal data, which is what an access-control finding shows; they stay in the run's folder, owner-only.
- The sandbox contains the model's commands and limits where they can go. It does not make a fragile target safe: a target can still fall over under honest testing.
- The isolation check reads what Docker reports and what the agent's routing tables say. It cannot show that Docker or the kernel has no flaw that lets a container escape, and it does not test what the proxy does with a request (the proxy has its own tests). Under a stronger runtime the routing tables are read from what that runtime reports: one that does not report them gets the run refused, never waved through.
- A sandbox run by a remote service (`PH4_SANDBOX=remote`, which OmniWarrant itself never sets) is not inspected: the engine cannot look inside a sandbox it did not start. Such a run goes on, and its report says the isolation was not checked instead of claiming it was. No other kind of sandbox may go on unchecked.

## Changing the sandbox

- Keep the agent's network internal and the proxy as its only exit. Do not give the agent a host mount, the Docker socket or extra capabilities.
- A change to how a container starts that changes what the agent can reach needs its check in `src/harnesses/pentest/engine/src/ph4/isolation.py` and its case in `src/harnesses/pentest/engine/tests/test_isolation.py`. A flag that makes the check fail is a reason to look at the flag, never to loosen the check.
- Do not add a flag, a setting or an environment variable that removes any of the engine container's hardening, and keep the read-back that refuses an engine whose limits Docker dropped.
- A new tool in the agent image must send the traffic marker, be pinned to an exact version or commit, and be named in this file. What it downloads goes through `src/harnesses/pentest/engine/docker/fetch_verified.py` with a recorded SHA-256, and a new `FROM` is pinned by digest (see "Pinned builds"); the tests refuse a raw `curl` or `wget` download and an unpinned image.
- Do not add other scanning engines to the sandbox. Results already produced by nmap, httpx, ffuf or nuclei can be imported as unverified leads, never as findings.
- Keep the tests that cover the sandbox: `tests/harnesses/pentest/images.test.ts`, `tests/harnesses/pentest/images-verified.test.ts`, `tests/harnesses/pentest/images-workflow.test.ts`, `tests/harnesses/pentest/image-pins.test.ts`, `tests/harnesses/pentest/docker.test.ts`, `tests/harnesses/pentest/hardening.test.ts`, `src/harnesses/pentest/engine/tests/test_hardening.py`, `src/harnesses/pentest/engine/tests/test_shell.py` and `src/harnesses/pentest/engine/tests/test_fetch_verified.py`, plus the safeguard tests in `docs/PENTEST-SAFEGUARDS.md`.
