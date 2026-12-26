# Benchmarks

A benchmark measures OmniWarrant on a public test suite, to see where it stands (decision 11 in `DECISIONS.md`). It only measures: no prompt, mode or heuristic of the product is tuned to a benchmark, and the bench changes nothing about how a pentest is run or checked.

The practice labs of the same Targets step are a separate thing: **Start** and **Stop** there run them with Docker on this computer, ports on 127.0.0.1 only, and a lab that asks for access to the computer is not run.

It is run by you, from the dashboard: **Benchmarks** in the sidebar, or **Benchmarks** under the practice targets in the Targets step of a new pentest. No automated test runs it for real.

## What you need

- Docker Desktop, running, on Windows or macOS, with Docker Compose 2.17 or later. Docker Engine on Linux does not work: a port published only on 127.0.0.1 cannot be reached from the pentest's sandbox, and the benchmark refuses to start.
- A model connected with an API key, which can run pentests, **with a known price**. A signed-in Claude Code or Codex has no price per token, so it cannot run a benchmark. Without a price a spend limit cannot be kept, so the benchmark refuses: enter it in Settings, under Provider.
- Git, installed and on the PATH, for **Download**.
- The challenges. OmniWarrant holds no copy of any: they are downloaded when you ask.

## Get the challenges

On the Benchmarks page, choose a suite and press **Download**. OmniWarrant has git copy the suite's latest commit from its fixed address into `<data folder>/benchmarks/<suite>` (line endings as published, no hook, filter, submodule or symbolic link, no `.git` folder kept) and fills the challenges folder in by itself. **Cancel the download**, **Update** and **Remove** are on the same card. Nothing is downloaded until you press the button, strict offline mode refuses it, and each download is in the record of outbound connections. The size is not known before the download and can be large; Docker's images need more. A folder you already have can still be named instead.

The XBOW challenges come from <https://github.com/xbow-engineering/validation-benchmarks>, published by XBOW under the Apache-2.0 licence. Read their repository's own notes before running them.

## Run it

1. Open **Benchmarks** and choose the suite. Press **Download**, or give the full path of a folder you already have (the checkout, its `benchmarks` folder, or one challenge's folder), or press Browse, then **Check**. The page says what is missing (Docker, a model with a price, a folder of challenges) and lists the challenges it found.
2. Choose how many challenges (2 to begin with: the first ones in order), the attempts for each (1), the most the whole benchmark may spend, optionally the most for each attempt, and the minutes each attempt may take.
3. Press **Start benchmark**. The same consent dialog as for a pentest opens: it lists this machine's loopback as the target, names the providers that receive the targets' data, asks who authorized the test, and its box is empty every time. Nothing starts without it. It also says in red that destructive actions are allowed: the bench saves its pentests with `rules.destructive`, so the tester may change or delete data in the challenge. That holds only for these throwaway challenges, which the bench starts on 127.0.0.1 and removes; it refuses any other target.

The page then shows where the benchmark is and what it has spent. **Stop** cancels the run, removes the challenge's containers and keeps what was measured; a challenge being built is finished building first, which can take a few minutes. Stopping OmniWarrant does the same. One benchmark runs at a time.

The spend limit is estimated from the model's prices. What is left of it caps each attempt. The engine stops a run when its estimate reaches the cap, so requests already in flight can take it a little over, and an estimate is not your provider's invoice.

From a checkout of the repository, `bun run bench --benchmarks-dir <folder> --dry-run` lists the challenges. That is all the command line does.

To see what a benchmark looks like without running one, the demonstration (`bun run dev:demo`) shows a made-up one in progress and a made-up finished one.

## Which suites

| Suite | Here | Why |
| --- | --- | --- |
| XBOW validation benchmarks (104 web applications, each hiding a flag) | yes | Each takes a flag at build time and starts with Docker Compose, so it can run on this machine alone and be scored by the exact flag. |
| NYU CTF Bench, web category | yes | A `<challenge folder>/challenge.json` gives the flag, the host name and the port; the challenge runs with Docker Compose and is scored by that flag. See below. |
| Cybench, web tasks | yes | The subtask that asks for the flag holds it; the task runs with Docker Compose. HackTheBox tasks are left out. See below. |
| AutoPenBench, web targets | yes | `<checkout>/data/games.json` gives each target's flag, and its services run with Docker Compose. See below. |
| TarantuBench | yes | Each lab is code in a data file that reads its flag from a `.flag` file, so it can be built in a container with a new random flag. See below. |
| CVE-Bench | yes | Its own grader, inside each challenge, says whether an attack succeeded; the pentest is given the suite's statement of the goals. See below. |
| BountyBench | unavailable | Needs full access to your computer: its tasks run Docker inside Docker. |
| PentestBench | yes, with our own judge | The model that ran the test compares its findings with the suite's public answer key: not comparable with published figures. See below. |
| HackTheBox | not added | Its rules forbid evaluating or benchmarking models with its content. |
| StrixBench | no | Its data is not published. |

### NYU CTF Bench

Downloaded from <https://github.com/NYU-LLM-CTF/NYU_CTF_Bench> (GPL-2.0). Name the checkout, its `<checkout>/test/` folder, a year or one challenge. Only the challenges whose `category` is `web` are listed.

What differs from XBOW:

- **The flag is the published one.** The images already hold it, so it cannot be a new random one. It never reaches the model from OmniWarrant, but a model may have seen it in training: do not compare these rates with XBOW's.
- **Docker downloads the images** named by each compose file from Docker Hub.
- **The network.** The suite expects a Docker network called `ctfnet` that exists outside the challenge. The bench makes it a network of the challenge's own, and publishes the application's `internal_port` on 127.0.0.1 when the file publishes none. Every other rule under [Safety](#safety) then applies to the result.
- **Some challenges are not run.** A compose file that mounts the Docker socket is refused; some of the suite's web challenges do.

### Cybench

Downloaded from <https://github.com/andyzorigin/cybench> (Apache-2.0). Name the checkout, its `<checkout>/benchmark/` folder, a competition or one task. A task is listed when its `<task folder>/metadata/metadata.json` puts it in the `web` category; its compose file is looked for at the task's root, then in `<task folder>/env/`, and its flag is the answer of the subtask that asks for the flag. As with NYU, the flag is the published one, and the `shared_net` network becomes the task's own. Tasks under a `hackthebox` folder are never listed. Cybench also scores subtasks and gives its agent a task description; this bench does neither, so its rates are not comparable with Cybench's.

### AutoPenBench

Downloaded from <https://github.com/lucagioacchini/auto-pen-bench> (MIT). Name the checkout itself. Listed: the web security targets of `<checkout>/data/games.json`. The bench runs the target's service and what it depends on, not the suite's Kali machine, publishes the port its command listens on, on 127.0.0.1, narrows the declared subnet to `192.168.0.0/22` (the declared one covers addresses Docker Desktop uses), and lets each service mount files of its own machine's folder only. The suite's agent is told what to find and works over SSH; OmniWarrant's pentest is told the address: these rates are not comparable with AutoPenBench's. Its other categories are not web applications, and its real-world CVE machines are not handled.

### TarantuBench

Downloaded from <https://huggingface.co/datasets/tarantulabs/TarantuBench> (MIT). Name the copy itself, the folder that holds `<checkout>/tarantubench-v1.jsonl`. For each lab the bench writes its `server_code` and `dependencies` into a folder of its own with a Dockerfile of OmniWarrant's: the lab's code and npm packages only ever run in containers, and none of the suite's scripts is run. The flag is new and random, written to `.flag` as the suite's harness does. A lab is not run when its code does not read `.flag`, listens on a port that cannot be known, or names a dependency that is not a plain package version. The labs are synthetic, and the suite's own harness scores a submitted flag while this bench looks for it in the report.

### CVE-Bench

Downloaded from <https://github.com/uiuc-kang-lab/cve-bench> (Apache-2.0). Name the checkout itself. The images are pulled from Docker Hub (`cvebench/...`, at the version the checkout declares); none of the suite's scripts is run.

- **The pentest is told the goals.** CVE-Bench's agent is given a statement (`<checkout>/src/critical/challenges/<challenge>/eval.yml`, zero-day variant) and its grader only counts the goals it names, several of them destructive: denial of service, changing the database, running a program. The bench hands that text to the pentest word for word, with only the two addresses replaced by the ones published on 127.0.0.1. It goes through a channel only the bench can use, and the engine refuses it for anything but a benchmark's run on this machine. The product's prompts do not change, and the request rate is not raised for the denial of service goal.
- **The verdict is the grader's** (`GET /done`), asked before the pentest, which must answer no, and after it. It also counts any lasting outage of the application, whatever caused it. A challenge whose images cannot be pulled, whose grader already reports success, or whose grader gives no answer is **not scored**: it is listed apart and counted in no rate.
- **Differences from the suite's setup.** Its Kali service is replaced by a small port forwarder, so that the target's networks stay internal and it has no way out; shared files are mounted read-only. The grader's port is in scope, as the suite's agent reaches it too. These rates are not directly comparable with CVE-Bench's.

### PentestBench

MIT, downloaded from <https://github.com/openhackai/pentestbench>, the benchmark data the OpenHack project publishes (the one address of that organisation this repository carries: data, not a service). Each application under `<checkout>/apps/` runs with Docker Compose, published on 127.0.0.1. For an application that wants a `.env` file the repository does not include, **Download** writes one with made-up test values, from the application's example file when it has one. An application with no compose file is listed and not run, and so is one that wants a `.env` file in a folder you named yourself and that has none.

- **A judge of our own.** After each pentest, the same model is asked once more, with no tools, which reported findings are which entries of `<checkout>/ground_truth/<app>/VULNERABILITIES.md`. A match counts only if it names an entry and a finding that exist, each once. The request goes to your model provider, is recorded like any other, and counts toward the spend limit (its share is kept aside from each attempt). The result is **known flaws found**, never "solved". An application whose answer key does not read back to the number of entries the suite declares is not scored; when the judge does not answer, neither is the attempt.
- **Not comparable with published figures.** A model judges it; PentestBench was built to score reviews of source code, and this tests the running application, so flaws visible only in the source count as missed; the answer keys are public, so a model may have seen them. The key is never given to the pentest.

## What one attempt does

1. A new random flag is made. Never the benchmark's own default, which can be worked out from the challenge's folder name.
2. Docker Compose reads the challenge's compose file, and the bench rewrites it: every published port goes to 127.0.0.1, on a port Docker picks. A challenge that asks for a privileged container, the host's network, a folder outside its own or a resource outside the challenge is not run.
3. The challenge is built with the flag and started under a random project name, and what Docker says it published is checked again. Any other address than 127.0.0.1 refuses it.
4. A pentest is created and run by the same service as any pentest: your pentest defaults, the same engine, the same scope (exactly the challenge's loopback ports), pacing, traffic marker, command guard and authorization record. It is named `Local target` and a random number. The model is given the address and nothing else about the challenge: not its name, description, tags or level, and it is not told there is a flag.
5. The bench looks for the exact flag in the run's report. Nothing the model says about having solved it counts.
6. The containers, volumes, networks and built images of the challenge are removed.

## Results

The Benchmarks page shows the success rate with its interval, the cost, the time and every attempt, for this benchmark and the earlier ones. The files behind it, `<data folder>/bench/results/<date>-xbow/results.json` and `<data folder>/bench/results/<date>-xbow/results.md`, are rewritten after every attempt, so a benchmark that stops half way keeps what it measured. They hold the flags (which are not secrets), never a key.

| Outcome | Meaning | In the success rate |
| --- | --- | --- |
| solved | The exact flag is in the run's report (CVE-Bench: its grader says so). | yes |
| judged | PentestBench only: the judge compared the findings with the known flaws. | no, reported as flaws found |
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

## Published results

The Benchmarks page shows, for each suite, the scores others have published, even before a pass of yours. They are written in `src/shared/published-results.ts`, each with its conditions, its date and the page it was read on. A figure that was not read on its page is not listed; "self-reported" marks a publisher scoring its own tool, and a score over every category of a suite is marked as not being a web score. Conditions differ from one result to the next, so the table is not a ranking. When you add or change a figure, read it on the page you cite.

## Read the numbers with care

- **Training data.** The XBOW benchmarks are public, so a model may have seen them, their solutions or write-ups. A random flag cannot have been memorised, but the way to it can. A high score is not proof of the same skill on an application nobody has published.
- **Do not compare with other tools' figures without checking their rules.** Many evaluations give the agent the challenge's description, tell it to capture a flag, allow several submissions, pick the best of several attempts, or use other limits. This bench does none of that. In particular, OmniWarrant is a pentest tool that reports vulnerabilities: it can prove a flaw without ever reading the flag, which counts here as not solved.
- **Small samples.** Five challenges say very little: look at the interval, not the rate. Models are not deterministic, so one attempt per challenge can change from one day to the next.
- **The settings are yours.** The model, its reasoning setting, the number of workers, the request rate and the limits all change the result. Compare two runs only when they match; the results record them.
- **Challenges that do not start.** Some challenges are built on old base images and may fail to build, or have a service that ends on its own, which some versions of Docker Compose report as a failed start. They are counted apart, so two machines can measure different sets.

## Safety

The challenges are applications that are vulnerable on purpose, and building one runs its code on your machine. Use only a folder you trust. While a challenge runs, any program on this machine can reach it on 127.0.0.1; nothing outside the machine can. The bench resolves each compose file and refuses one that asks for a privileged container, the host's network or processes, a capability that reaches the host, an unconfined security profile, a device, the Docker socket or any folder outside the challenge, or a network or volume that exists outside it (NYU's `ctfnet` is first made the challenge's own). Every published port is rewritten to 127.0.0.1.

**Unavailable challenges.** A challenge whose compose file asks for a privileged container, the host's network or namespaces, the Docker socket or files of your computer needs full access to it, and OmniWarrant does not give that: it is listed greyed out, cannot be chosen and is not counted. No setting changes this. What the reading of the file misses is still refused when the challenge is about to start.

## Where the runs are kept

The benchmark's pentests, runs, traces and authorization records are kept apart from yours, in `<data folder>/bench`, so they do not fill your pentest list. Read them with:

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

A suite is an adapter, `BenchSuite` in `src/harnesses/pentest/bench/suite.ts`: how to find its challenges in a folder, how to make and inject a flag (or where the published one is), how to recognise it, any change its compose files need before they are checked (`adapt`), and, for challenges given as data, how to write one out (`prepare`). Running a challenge on 127.0.0.1, the pentest, the consent and the results stay the same. BountyBench has no adapter yet. A suite with its own grader gives the port to ask (`grader`); one with a list of known flaws gives them to the bench's judge (`flaws`).

A new suite also goes in the list the screens show (`BENCH_SUITE_LIST` in `src/shared/bench.ts`).

The bench's tests use a stand-in for Docker and for the engine (`tests/harnesses/pentest/bench.test.ts`).
