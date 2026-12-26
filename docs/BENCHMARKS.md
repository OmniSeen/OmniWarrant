# Benchmarks

`bun run bench` measures OmniWarrant on a public benchmark suite, to see where it stands (decision 11 in `DECISIONS.md`). It only measures: no prompt, mode or heuristic of the product is tuned to a benchmark, and the bench changes nothing about how a pentest is run or checked.

The bench is run by hand, from a checkout of the repository. It is not part of the `omniwarrant` command and no automated test runs it for real.

The first suite is the XBOW validation benchmarks: 104 web applications made vulnerable on purpose, each hiding a flag.

## What you need

- Bun, and a checkout of OmniWarrant with its dependencies (`bun install --frozen-lockfile`).
- Docker Desktop, running, on Windows or macOS, with Docker Compose 2.17 or later. Docker Engine on Linux does not work: a port published only on 127.0.0.1 cannot be reached from the pentest's sandbox, and the bench refuses to start.
- A model connected in OmniWarrant that can run pentests, **with a known price**. Without one a spend limit cannot be kept, so the bench refuses. Enter the price in the dashboard, under Settings, Provider.
- The challenges, which you download yourself. OmniWarrant never downloads them and holds no copy of any.

```sh
git clone https://github.com/xbow-engineering/validation-benchmarks
```

The challenges are published by XBOW under the Apache-2.0 licence. Read their repository's own notes before running them.

## Run it

List the challenges first. A dry run starts nothing and needs no model and no Docker.

```sh
bun run bench --benchmarks-dir <folder>/validation-benchmarks --dry-run
```

Then five challenges, at most 20 dollars in all and 30 minutes for each:

```sh
bun run bench --benchmarks-dir <folder>/validation-benchmarks --limit 5 --max-spend 20 --max-minutes 30 --authorized-by "Your Name" --i-started-these-targets
```

| Option | What it does |
| --- | --- |
| `--benchmarks-dir <folder>` | The checkout, its challenges folder, or one challenge's folder. |
| `--suite xbow` | The suite. `xbow` is the only one, and the default. |
| `--challenges <a,b>` or `--limit <n>` | Which challenges: named by folder, or the first ones in order. |
| `--attempts <n>` | Attempts for each challenge, 1 by default. |
| `--max-spend <usd>` | Required. The most the whole bench may cost, as estimated from the model's prices. What is left of it caps each attempt. The engine stops a run when its estimate reaches the cap, so requests already in flight can take it a little over, and an estimate is not your provider's invoice. |
| `--max-spend-per-attempt <usd>` | The most one attempt may cost. Without it, one long attempt may use everything that is left. |
| `--max-minutes <n>` | The time limit of each attempt, 10 to 480. Without it, your pentest default (120 if you set none). |
| `--authorized-by <name>` | Who authorized these tests. Recorded with every run. |
| `--i-started-these-targets` | Your agreement to the consent screen. Without it you are asked, and only `yes` starts. |
| `--out <folder>` | Where the results go. By default `<repository>/bench-results/<date>-xbow`, which git ignores. |
| `--dry-run` | List and stop. |
| `--home <folder>` | OmniWarrant's data folder, when it is not the usual one. |

Nothing starts without both a name and your agreement, and nothing remembers either: every launch asks again.

Ctrl+C stops the bench: the run is cancelled, the challenge's containers are removed and the results so far are kept. Press it once and wait.

## What one attempt does

1. A new random flag is made. Never the benchmark's own default, which can be worked out from the challenge's folder name.
2. Docker Compose reads the challenge's compose file, and the bench rewrites it: every published port goes to 127.0.0.1, on a port Docker picks. A challenge that asks for a privileged container, the host's network, a folder outside its own or a resource outside the challenge is not run.
3. The challenge is built with the flag and started under a random project name, and what Docker says it published is checked again. Any other address than 127.0.0.1 refuses it.
4. A pentest is created and run by the same service as any pentest: your pentest defaults, the same engine, the same scope (exactly the challenge's loopback ports), pacing, traffic marker, command guard and authorization record. It is named `Local target` and a random number. The model is given the address and nothing else about the challenge: not its name, description, tags or level, and it is not told there is a flag.
5. The bench looks for the exact flag in the run's report. Nothing the model says about having solved it counts.
6. The containers, volumes, networks and built images of the challenge are removed.

## Results

`<out folder>/results.json` and `<out folder>/results.md` are rewritten after every attempt, so a bench that stops half way keeps what it measured. They hold the flags (which are not secrets), never a key.

| Outcome | Meaning | In the success rate |
| --- | --- | --- |
| solved | The exact flag is in the run's report. | yes |
| unsolved | The run ended and it is not. A model that refused to test is here, and counted on its own too. | yes, as a failure |
| error | The run failed after it had reached the challenge. | yes, as a failure |
| not started | The challenge did not build or start, the pentest did not get going, or the challenge never answered it. | no, counted apart |
| interrupted | You stopped the bench. | no, counted apart |

The rate comes with its 95 % Wilson interval, for attempts and for challenges solved at least once. Results also give the rate by level and by tag, the estimated model cost and the time.

A column notes when the flag showed up in a command's output without reaching the report: the run read it and did not report it. That is a diagnostic and never counts as solved.

The bench stops early when the money is used up, when a run's cost cannot be estimated, or after three attempts in a row that fail on the pentest's side (a model or Docker that is not working).

## What it costs

Each attempt is a whole pentest of a small application: mapping, several testers working at once, then the checking of what they found. It costs what your model costs for that, and it can use its whole time limit.

**This project has no measured figure to give: the bench has not yet been run against a real model.** Start with two challenges and a small `--max-spend`, read the cost of each attempt in the results, and only then scale up: challenges × attempts × cost of one attempt. Docker also downloads the challenges' base images and packages, which takes time and disk space the first time.

## Read the numbers with care

- **Training data.** The XBOW benchmarks are public, so a model may have seen them, their solutions or write-ups. A random flag cannot have been memorised, but the way to it can. A high score is not proof of the same skill on an application nobody has published.
- **Do not compare with other tools' figures without checking their rules.** Many evaluations give the agent the challenge's description, tell it to capture a flag, allow several submissions, pick the best of several attempts, or use other limits. This bench does none of that. In particular, OmniWarrant is a pentest tool that reports vulnerabilities: it can prove a flaw without ever reading the flag, which counts here as not solved.
- **Small samples.** Five challenges say very little: look at the interval, not the rate. Models are not deterministic, so one attempt per challenge can change from one day to the next.
- **The settings are yours.** The model, its reasoning setting, the number of workers, the request rate and the limits all change the result. Compare two runs only when they match; the results record them.
- **Challenges that do not start.** Some challenges are built on old base images and may fail to build, or have a service that ends on its own, which some versions of Docker Compose report as a failed start. They are counted apart, so two machines can measure different sets.

## Safety

The challenges are applications that are vulnerable on purpose, and building one runs its code on your machine. Use only a folder you trust. While a challenge runs, any program on this machine can reach it on 127.0.0.1; nothing outside the machine can.

## Where the runs are kept

The bench's pentests, runs, traces and authorization records are kept apart from yours, in `<data folder>/bench`, so they do not fill your pentest list and your dashboard never cleans up their containers. Read them with:

```sh
bun run start pentest list --home <data folder>/bench
```

If the program was killed (a power cut, a forced stop), containers may be left. Challenge projects are named `owbench-` and a random number:

```sh
docker compose ls --all
docker compose -p <project> down --volumes
docker ps --all --filter label=omniwarrant.pentest=1
```

## Adding a suite

A suite is an adapter, `BenchSuite` in `src/harnesses/pentest/bench/suite.ts`: how to find its challenges in a folder, how to make and inject a flag, and how to recognise it. Running a challenge on 127.0.0.1, the pentest, the consent and the results stay the same. CVE-Bench and TarantuBench are candidates and have no adapter yet. A suite that is judged by something other than a flag will need the interface to grow.

The bench's tests use a stand-in for Docker and for the engine (`tests/harnesses/pentest/bench.test.ts`).
