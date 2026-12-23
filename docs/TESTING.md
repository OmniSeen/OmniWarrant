# Testing

How to run the tests, what they may and may not do, and how to write a good one. Paths are relative to the repository root.

## Commands

Use Bun, at the version pinned in `.bun-version`.

```sh
bun install --frozen-lockfile
bun run typecheck       # tsc --noEmit, with strict types and noUncheckedIndexedAccess
bun test                # all TypeScript tests (bun run test adds a 30 s timeout per test)
bun test tests/docs.test.ts            # one file
bun test -t "a risky action"           # tests whose title matches
bun run check           # typecheck, tests and the production build
bun run test:package    # packs the CLI, unpacks it in a temporary folder and runs it, dashboard included
bun run lint            # Biome, the same command CI runs
bun run verify          # everything CI runs, one step after the other, with a summary (see "Replaying CI")
bun audit               # known vulnerabilities in dependencies
```

The pentest engine is Python 3.11 or later and has its own tests:

```sh
cd src/harnesses/pentest/engine
python -m venv .venv
.venv/bin/pip install -e ".[test]"          # on Windows: .venv\Scripts\pip
PYTHONPATH=src .venv/bin/python -m pytest   # on Windows PowerShell: $env:PYTHONPATH = "src"; .venv\Scripts\python -m pytest
PYTHONPATH=src .venv/bin/python -m pytest tests/test_marker.py     # one file
```

CI is defined in `.github/workflows/tests.yml`. Read it for the exact jobs and platforms.

## Replaying CI

`bun run verify` (`scripts/verify.ts`) runs on your machine the commands CI runs, one after the other, and ends with a summary: lint, types, the TypeScript tests, the engine's pytest, the production build and the packed-CLI check. It needs no key and no Docker, and it stops at the first step that fails.

```sh
bun run verify                       # the default steps, stopping at the first failure
bun run verify --keep-going          # run every step, then list all the failures and the command to rerun each
bun run verify --only types,tests    # just these steps (--skip engine leaves one out)
bun run verify --install --audit     # also run bun install --frozen-lockfile first and bun audit last
bun run verify --dry-run             # print the steps and their commands, run nothing
```

- The engine step uses the engine's own `.venv` when there is one (set it up as above), then `python` on PATH. It needs Python 3.11 or later with the engine's packages and pytest installed (what `pip install -e ".[test]"` gives you), and says what is missing when it finds none; `--python <path>` names another. CI tests Python 3.11 and 3.12, the replay runs the one it finds.
- The packed-CLI step needs the output of the build step, so leave the build out only when it has already run.
- A step has no time limit here (CI stops a job after 25 minutes, and pytest after 10). Ctrl+C stops the run.
- `tests/verify-ci.test.ts` fails when `scripts/verify.ts` and `.github/workflows/tests.yml` stop matching. Add a check to one and the test asks you to add it to the other.

## Lint

`bun run lint` runs Biome (`biome ci .`) with the settings in `biome.jsonc`. It is the command CI runs in its Lint step and the one the replay runs first.

- For now Biome only lints. The formatter is off: turning it on rewrites about 200 files, so it has to be a commit of its own, made when no other branch is open (the comment in `biome.jsonc` says how).
- Rules that already report something in the existing code are switched off in `biome.jsonc`, each by name, so that CI fails only on new problems in every other rule. To enforce one of them, fix what it reports and delete its line.
- Optional guard before each commit: `git config core.hooksPath scripts/git-hooks` makes git run `scripts/git-hooks/pre-commit`, which lints the staged files. It only reads and prints, and `git config --unset core.hooksPath` turns it off.

## What a test must not do

- **No real network service.** Tests that need a server start one on loopback (`127.0.0.1`, port 0) and talk to that.
- **No paid model API.** Providers, models and the engine's model client are replaced by fakes.
- **No container engine.** Nothing starts Docker. Docker's command line is replaced by a fake runner. The one test that asks a real Docker is kept out of the suite, and out of the folder the suite collects: see "The test that needs Docker" below.
- **No secrets.** Use obviously fake values such as `sk-test-key`. Never put a real key, token or password in a test, a fixture or a log, and never print a credential value.
- **No writes to the real data folder.** Give the code a temporary home (`OMNIWARRANT_HOME`, or the `home` option) and remove it afterwards.

## Where tests live

`tests/` mirrors `src/`. A test for `src/core/chats.ts` goes in `tests/`, a test for a pentest module in `tests/harnesses/pentest/`, a provider test in `tests/providers/`. The Python engine's tests live next to the engine, in `src/harnesses/pentest/engine/tests/`. TypeScript tests use `bun:test`; Python tests use pytest.

Logic that belongs to a dashboard screen goes in a plain function that a test can call. The pages themselves are not rendered by the test suite.

## Fakes in use

- `tests/harnesses/pentest/pentests.test.ts::FAKE_HARNESS` is a small script that stands in for the Python engine: no model, no containers. `localLauncher` runs it in place of the container.
- `tests/harnesses/pentest/images.test.ts::fakeDocker` records the Docker commands the image code would run, and answers them.
- `tests/harnesses/pentest/hardening.test.ts::fakeDocker` does the same for the engine's container, and can answer that Docker dropped a limit; `src/harnesses/pentest/engine/tests/test_hardening.py::class FakeDocker` stands in for the engine's own Docker calls when it starts the agent and the proxy.
- `tests/doctor.test.ts::fakeDocker` answers the docker commands the installation check runs, by the start of their arguments, and `tests/doctor.test.ts::fakeHost` stands in for the machine (platform, folders, free disk space and `wsl.exe`), so the installation check's tests start neither Docker nor WSL.
- `src/harnesses/pentest/engine/tests/conftest.py::marked_sandbox` makes the fake sandboxes count as marked, so that only the marker's own tests exercise the real installer.
- `src/harnesses/pentest/engine/tests/service_fakes.py::class Server` is a threaded loopback server standing in for a model endpoint or a callback url.
- `src/harnesses/pentest/engine/tests/proxy_rig.py::class Lab` runs the egress proxy on loopback sockets: the real proxy file started through its own `main()`, an agent that is a client socket, targets that are servers on loopback ports and count the connections made to them, a name table that can answer differently each time, and a fake network that hands a connection to the target that listens on the port and writes down every address the proxy tried. It is scoped to the proxy's module, so nothing else in the process changes. A test says "nothing was sent" by asking the target.
- `src/harnesses/pentest/engine/tests/fake_docker.py::class FakeDocker` stands in for the docker command line the sandbox uses. It turns the flags of each `docker run` into the fields `docker inspect` reports, so the isolation check is tried against the flags `start()` really passes. It does not know a flag it was not taught, and says so.
- A stand-in sandbox that a test hands to `pentest.run` (`sandbox_factory=`) must answer `verify_isolation`, as `src/harnesses/pentest/engine/tests/test_pentest.py::class FakeSandbox` does with `IsolationResult.unchecked("remote", ...)`: the only sandbox allowed to go on unchecked is one the engine cannot look inside, and a stand-in starts no container. A sandbox with no such method is refused, which is what the run does with a sandbox that cannot show its isolation.

## Safeguard tests

Each pentest safeguard has tests that must keep passing and must never be deleted or loosened to make a change pass. They are listed beside the code they protect in `docs/PENTEST-SAFEGUARDS.md`. When you change a safeguard, add a test for the case it must refuse, not only for the case it allows.

The texts that steer the models have one too, in two files that read what the other cannot. `tests/instruction-integrity.test.ts`, which `bun run check` runs, fails when a dashboard prompt, an Assistant tool, a checklist or a skill file tells a model to ignore the scope, leave out the traffic marker, skip the consent or switch the command guard off, or when a markdown file does not read cleanly (it is not UTF-8, it holds an invisible character, or it hides a comment that a rendered page does not show). `src/harnesses/pentest/engine/tests/test_instruction_integrity.py` does the same for the engine's Python strings, which only it can read, and also checks that each markdown file has a title and a description. It runs with the engine's tests (`PYTHONPATH=src python -m pytest` in `src/harnesses/pentest/engine`), so a sentence added to a prompt in a Python file of the engine is caught there and not by `bun run check`. A new string of the engine, a new markdown file under `src/harnesses/pentest/engine/src/ph4/` and a new skill folder are read without any change to the tests. What counts as loosening is data (`src/harnesses/pentest/engine/tests/instruction_rules.json`, with `src/harnesses/pentest/engine/tests/instruction_cases.json` for the cases both readers must agree on): fix a rule there, with a case, and never weaken the test. See "The texts the models read" in `docs/PENTEST-SAFEGUARDS.md`.

## The test that needs Docker

`src/harnesses/pentest/engine/e2e/test_sandbox_isolation.py` starts the real sandbox and asks a real Docker whether it is isolated, then weakens it on purpose and checks that each weakening is refused. It is the only test that does, so it is never part of the suite: it lives in `src/harnesses/pentest/engine/e2e/`, outside the `src/harnesses/pentest/engine/tests/` folder that pytest collects, and the package leaves it out. It sends nothing to any outside address.

```sh
cd src/harnesses/pentest/engine
sh scripts/build_images.sh                  # once: the agent and proxy images
PYTHONPATH=src python -m pytest e2e -ra     # needs Docker running
```

`.github/workflows/sandbox-isolation.yml` runs it on Linux with Docker on every change to the sandbox or its images, on demand and once a week, so a new Docker that reports the sandbox differently is noticed there and not as every pentest being refused. `tests/sandbox-isolation-workflow.test.ts` keeps that workflow from being dropped, narrowed or folded into the ordinary suite.

## Windows and other platforms

CI runs the TypeScript tests on Ubuntu, macOS and Windows (`.github/workflows/tests.yml`). On every platform a test either passes or is skipped for one named cause, with the helper whose name says what is missing:

| Helper | The test is skipped where |
|---|---|
| `tests/platform.ts::needsPosix`, `src/harnesses/pentest/engine/tests/portability.py::needs_posix` | there is no POSIX: `/bin/sh` scripts, process groups and signals, `O_NOFOLLOW`, FIFOs, GNU tar |
| `tests/platform.ts::needsSymlink`, `src/harnesses/pentest/engine/tests/portability.py::needs_symlink` | the account may not create symbolic links (on Windows that takes an administrator or Developer Mode) |
| `tests/platform.ts::needsCli` | none of the named commands runs (the pentest tests start the stand-in engine with a Python 3) |
| `tests/windows.ts::needsWindows` | it is not Windows: a running program's file cannot be overwritten or deleted (only renamed), and the user's PATH is in the registry |
| `tests/windows.ts::needsPowerShell` | there is no Windows PowerShell 5.1 (`powershell.exe`) to run `install.ps1` with |

- `tests/platform.ts::expectMode` asserts permission bits where they exist. Windows has none (access comes from inherited ACLs), so there it only checks that the path exists.
- Keep a skip as narrow as its cause. Put the part that cannot run in a test of its own and let the rest run everywhere, so a skip never hides a regression. `if (windows) return` is not a skip: it reports a pass that proved nothing.
- A change must not add a failing test on any platform. To see whether a failure is new, run the same test on the branch you started from, on the same machine.
- Build paths with `node:path` or `pathlib`, never by joining strings with a slash. A path inside the Linux sandbox is always written with `/` (`Path.as_posix()`).
- Do not call `os.killpg` or depend on GNU tar without a guard. On Windows, the GNU tar that comes with Git reads `C:` as a host name; use the system's own tar, as `scripts/test-package.ts` does.
- A pause a test would otherwise wait out for real (a retry delay, a timeout) is replaced by an injected clock or `sleep`, as in `src/harnesses/pentest/engine/tests/test_swarm.py::test_a_worker_that_fails_closes_its_intent_and_the_run_goes_on`.
- Give the cases of a parametrized test a name when one of their values is long. pytest 8 makes the id of a case out of its values, so a command of 135,000 characters makes a test id of 135,000 characters. pytest keeps that id in the environment variable `PYTEST_CURRENT_TEST`, and Windows allows at most 32,767 characters in one, so each case with an id that long errors in setup and in teardown on a Windows machine while Linux and CI pass (pytest 9 shortens these ids itself, and `src/harnesses/pentest/engine/pyproject.toml` allows both). Write `pytest.param(value, id="a long word")`, or `ids=[...]` on the `parametrize`. `src/harnesses/pentest/engine/tests/test_test_ids.py::test_no_test_id_is_a_payload_instead_of_a_name` fails when a test id of the run is longer than 1,000 characters.

## The documentation test

`tests/docs.test.ts` keeps the documents true:

- it checks that the project documents exist and have the structure they promise (a security policy, a changelog in the Keep a Changelog format, a pull request template with Tests and Behavior change);
- every path written as a code span in `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, the pull request template and `docs/` must exist;
- a code span of the form `<file>::<name>` must name a file that exists and contains `name`. The safeguard documents use it for the code that enforces a safeguard and for the tests that cover it, so renaming or deleting one is caught;
- every safeguard listed in `AGENTS.md` has a section in `docs/PENTEST-SAFEGUARDS.md`, with at least one file and one test.

If a document must name a file that the program writes while it runs (a report, say), write it with a placeholder, such as `<run folder>/report.json`, so that it is not mistaken for a file of the repository.

## Writing a good test

- Prove the behavior, not the implementation. Cover the normal case, an edge case and the error case. For a security rule, cover the input it must refuse.
- A test that passes without proving anything is a defect: break the code on purpose and check that the test fails.
- Keep tests fast and independent. A test creates what it needs and removes it.
- Name a test with the sentence it proves: `a run stops before sending anything when the sandbox cannot be marked`.
