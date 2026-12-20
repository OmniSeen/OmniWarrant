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

## What a test must not do

- **No real network service.** Tests that need a server start one on loopback (`127.0.0.1`, port 0) and talk to that.
- **No paid model API.** Providers, models and the engine's model client are replaced by fakes.
- **No container engine.** Nothing starts Docker. Docker's command line is replaced by a fake runner.
- **No secrets.** Use obviously fake values such as `sk-test-key`. Never put a real key, token or password in a test, a fixture or a log, and never print a credential value.
- **No writes to the real data folder.** Give the code a temporary home (`OMNIWARRANT_HOME`, or the `home` option) and remove it afterwards.

## Where tests live

`tests/` mirrors `src/`. A test for `src/core/chats.ts` goes in `tests/`, a test for a pentest module in `tests/harnesses/pentest/`, a provider test in `tests/providers/`. The Python engine's tests live next to the engine, in `src/harnesses/pentest/engine/tests/`. TypeScript tests use `bun:test`; Python tests use pytest.

Logic that belongs to a dashboard screen goes in a plain function that a test can call. The pages themselves are not rendered by the test suite.

## Fakes in use

- `tests/harnesses/pentest/pentests.test.ts::FAKE_HARNESS` is a small script that stands in for the Python engine: no model, no containers. `localLauncher` runs it in place of the container.
- `tests/harnesses/pentest/images.test.ts::fakeDocker` records the Docker commands the image code would run, and answers them.
- `src/harnesses/pentest/engine/tests/conftest.py::marked_sandbox` makes the fake sandboxes count as marked, so that only the marker's own tests exercise the real installer.
- `src/harnesses/pentest/engine/tests/service_fakes.py::class Server` is a threaded loopback server standing in for a model endpoint or a callback url.

## Safeguard tests

Each pentest safeguard has tests that must keep passing and must never be deleted or loosened to make a change pass. They are listed beside the code they protect in `docs/PENTEST-SAFEGUARDS.md`. When you change a safeguard, add a test for the case it must refuse, not only for the case it allows.

## Windows and other platforms

Some tests exercise behavior that exists only on POSIX systems: creating symbolic links, reading a `C:` path with GNU tar, calling `os.killpg`. On Windows they are skipped or, where they have not been ported yet, they fail for reasons unrelated to the code.

- A change must not add a failing test. To see whether a failure is new, run the same test on the branch you started from, on the same machine, and compare the lists: `bun test 2>&1 | grep "(fail)"`.
- When a test needs a POSIX feature, skip it only on the platform that lacks it, say why in a comment, and keep the skip as narrow as its cause. A broad skip hides a regression. TypeScript: `test.skipIf(process.platform === "win32")`, as in `tests/progress.test.ts::skipIf(process.platform === "win32")`. Python: `@pytest.mark.skipif(os.name == "nt", reason="...")`.
- Build paths with `node:path` or `pathlib`, never by joining strings with a slash.
- Do not call `os.killpg` or depend on GNU tar without a guard.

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
