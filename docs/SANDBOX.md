# The pentest sandbox

A pentest tests a running web application from the outside, as an attacker would. Everything the model writes runs inside Docker, in a sandbox whose only exit is a proxy that allows the hosts in scope. Nothing the model writes ever runs on the host. This file describes what runs, how it is locked down, and where its limits are. The rules it implements are in `docs/PENTEST-SAFEGUARDS.md`. Paths are relative to the repository root.

OmniWarrant needs a running Docker, and it does not download or install Docker for you. When Docker is installed but stopped, the Pentests page can start it. On Windows, use Docker Desktop with the WSL 2 backend.

## The three images

Each image is built from a Dockerfile in `src/harnesses/pentest/engine/docker/`.

| Image | Dockerfile | What it is |
|---|---|---|
| engine (`runner`) | `src/harnesses/pentest/engine/docker/runner.Dockerfile` | The Python engine itself, so the host needs no Python. It drives the other two containers through the host's Docker socket. |
| agent | `src/harnesses/pentest/engine/docker/agent.Dockerfile` | The sandbox the model's commands run in: a browser, an HTTP client, the tools below. |
| proxy | `src/harnesses/pentest/engine/docker/proxy.Dockerfile` | The egress proxy, `src/harnesses/pentest/engine/docker/egress_proxy.py`. |

The agent image holds bash, curl, jq, netcat, openssl, git and DNS tools, Python with `requests`, `pyjwt` and Playwright (with Chromium), sqlmap and jwt_tool (each pinned to an exact commit), ffuf (pinned by version) and discovery wordlists (pinned by commit). Pinning means a rebuild gives the same tools and a changed upstream cannot slip in. `rules.scanners` tells the tester whether it may use fuzzers and scanners such as ffuf and sqlmap.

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

- The **engine container** holds the engagement and the model key (copied in with `docker cp`, deleted from the host's scratch folder before the run starts). It calls the model provider and gives the agent one shell tool.
- The **proxy container** is on the default network, which gives it a way out, and on the internal network, where the agent can reach it as `proxy`.
- The **agent container** is on the internal network only. That network is created with `--internal`, so it has no route out. Its HTTP and HTTPS proxy settings point at the proxy and nothing is excluded from them.

## The agent container

`src/harnesses/pentest/engine/src/ph4/sandbox.py` starts it with:

- a read-only root filesystem, and small writable in-memory folders for `/tmp`, `/work` and the agent's home;
- all Linux capabilities dropped and `no-new-privileges`;
- an unprivileged user (uid 10001), a 4 GB memory cap and a limit on the number of processes;
- no host mounts, no Docker socket and no privileged mode.

`Sandbox.describe` reads these settings back from Docker, and the run's report keeps them, so a run shows what it ran under.

## The proxy

`src/harnesses/pentest/engine/docker/egress_proxy.py` is the only way out. It is also read-only, drops all capabilities and runs as an unprivileged user (uid 10002), with a small memory and process cap. It is configured with environment variables: the allowed hosts, the rate, the engagement id and the local-name rewrites.

- **Scope.** A request to a host that is not in the allowlist gets a 403 before anything is sent. An entry can be a host, `host:port`, or `*.example.com`.
- **DNS.** A name is resolved in the proxy, and the connection goes to an address that was checked. A name that first resolved to a public address may not later resolve to a private, loopback, link-local or reserved one. A name allowed only through a wildcard never reaches an internal address.
- **Pacing.** A token bucket spaces requests evenly. Inside an HTTPS tunnel the proxy cannot see requests, so each burst of data counts as one.
- **Marker.** On plain HTTP the proxy sets `X-OmniWarrant-Engagement` and replaces any value the agent set. It also replaces the agent's `Host` header, so a shared server cannot be asked for another site.
- **Log.** Every decision (allowed, blocked, upstream error) is one JSON line. The engine saves them with the run's results.

## HTTPS and the traffic marker

The proxy cannot add a header inside an HTTPS tunnel, so before anything is sent the engine configures the sandbox's own clients (`src/harnesses/pentest/engine/src/ph4/marker.py`): curl, ffuf and Python's HTTP client, which sqlmap, jwt_tool and the mapping probe use, and every browser context Playwright opens. It reads the result back, and if the sandbox cannot be marked the run stops before it sends a single request. A tool added to the image must be marked the same way.

## The browser guide

Besides the test checklist, the engine places a short guide in the sandbox at `/tmp/ph4/browser.md` (the file is `src/harnesses/pentest/engine/src/ph4/assets/browser.md`) and tells the tester where it is. The tester reads it when it wants a browser, so a run that never opens one pays for a single sentence. The guide covers one saved session per account (Playwright's storage state, kept in the sandbox), reading a page as text before acting on it, waiting for the network, a screenshot as proof, no stealth options, and stopping at a CAPTCHA or a login code the tester cannot get. It is advice and enforces nothing: the marker, the scope and the pacing come from the sandbox, as described above. A screenshot stays in the sandbox and is deleted with it when the run ends, so the guide has the tester quote what the page shows in the finding's evidence.

## Targets on your machine

When the target is on this machine (`localhost`, `127.0.0.1`, `::1` or `host.docker.internal`), the proxy rewrites those names to the Docker host gateway (`host.docker.internal`) and treats them as internal by design. For every other name, an internal address is refused.

## Data in and out

- **Secrets.** The model key and the test-account passwords go into the engine container as files and are removed from the host's scratch folder before the run starts. They are never written to a run's record.
- **Source code.** When the owner gives a folder of the application's source, OmniWarrant copies the same files a code scan reads (secrets, dependencies, build output and ignored files stay out) into the sandbox under `/work/source`, for the tester to read. Only regular files are copied.
- **Results.** The engine's report, events, transcript and proxy log are copied out of the container when it ends. If that copy fails, the container is kept so the results can be recovered, and the run says so.

## Where the images come from

Each image is tagged with a hash of the files it is built from (`src/harnesses/pentest/images.ts`), so a new OmniWarrant version gets new images and an unchanged one reuses what it has. Prebuilt images are pulled only by a recorded digest (`src/harnesses/pentest/engine/image-digests.json`), never by a tag, because a tag can be overwritten and the engine image is started with the Docker socket. An image with no recorded digest, or a machine that cannot pull, builds the image locally instead.

## Cleanup

Each run's containers and network carry the label `ph4.job=<job id>`. The engine removes them when it ends. When a run is stopped or killed, OmniWarrant removes whatever is left (`removeLeftovers` in `src/harnesses/pentest/runner.ts`), and only the containers its own data folder started.

## Limits

- The engine container has the host's Docker socket, so it can control Docker on the host. The agent never sees that socket.
- The proxy marks and paces what it can see. It cannot see inside HTTPS, so there the marker comes from the sandbox's clients and the rate is per burst of data.
- A request built by hand over a raw socket to an HTTPS target is not marked by anything but the tester's own care.
- The sandbox contains the model's commands and limits where they can go. It does not make a fragile target safe: a target can still fall over under honest testing.

## Changing the sandbox

- Keep the agent's network internal and the proxy as its only exit. Do not give the agent a host mount, the Docker socket or extra capabilities.
- A new tool in the agent image must send the traffic marker, be pinned to an exact version or commit, and be named in this file.
- Do not add other scanning engines to the sandbox. Results already produced by nmap, httpx, ffuf or nuclei can be imported as unverified leads, never as findings.
- Keep the tests that cover the sandbox: `tests/harnesses/pentest/images.test.ts`, `tests/harnesses/pentest/docker.test.ts` and `src/harnesses/pentest/engine/tests/test_shell.py`, plus the safeguard tests in `docs/PENTEST-SAFEGUARDS.md`.
