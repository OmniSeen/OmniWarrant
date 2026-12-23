# Changelog

All notable changes to OmniWarrant are recorded in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project will follow [Semantic Versioning](https://semver.org/) once it publishes releases.

OmniWarrant starts from the upstream release 2.1.1 (see `NOTICE.md`). It has not published a release of its own yet, and `package.json` still carries that inherited number.

How to keep it up to date:

- Add each change under `## [Unreleased]`, in the same pull request that makes it.
- Use only these headings: Added, Changed, Deprecated, Removed, Fixed, Security.
- Security is also where every change to a pentest safeguard goes (authorization, consent, traffic marker, scope and pacing, non-destructive default, the record), including a change that makes one stricter. Say which safeguard changed and how. A change that would weaken one is not accepted (see `docs/PENTEST-SAFEGUARDS.md`).
- To publish a release, rename `[Unreleased]` to `[x.y.z] - YYYY-MM-DD` and start a new empty `[Unreleased]` above it. The release notes are that section.

## [Unreleased]

### Added

- `SECURITY.md`, `CONTRIBUTING.md`, this changelog, a pull request template and a `docs/` folder (architecture, pentest safeguards, sandbox, testing). `tests/docs.test.ts` fails when a file, test or name they cite no longer exists.
- Two links in the dashboard sidebar, "Release notes" and "Report a vulnerability", that show this changelog and `SECURITY.md` without leaving the app.
- `NOTICE.md` and `ORIGINE.md`, which record where the code comes from and what remains to be done before publication.
- `DECISIONS.md`, the owner's product decisions, and a rewritten `AGENTS.md` for OmniWarrant.
- Named request rates for pentests: Quiet (2 requests per second), Balanced (5) and Standard (20, the existing default), with Custom for a number of the person's own. There is no pace without a limit and none faster than Standard among the three, and Custom keeps the bounds of 0.1 to 100.

- An "Engine tests" job in `.github/workflows/tests.yml` runs the pentest engine's Python tests on Ubuntu with Python 3.11 and 3.12, and `tests/ci-workflow.test.ts` fails if the job is removed, renamed or narrowed. The owner still has to mark both checks as required in the repository settings once the repository is hosted.
- Approval cards in the Assistant for changing settings (each value shown as before and after) and for starting a source scan (folder, provider that receives excerpts, model and limits), and for triage and Docker actions once the same answer has read text that came from elsewhere. Nothing runs before the person presses Run.
- `bun run release:key FILE` lets the owner create the release signing key pair outside the repository. The private key is never printed and never overwritten.
- Settings > Workspace > Updates now says whether this copy's signature was checked. An update checks a release's signature when it installs it and keeps a note of that on this machine (the version, the fingerprint of the key whose signature held, the SHA-256 of the executable it installed, and the time). The card shows "Signed version" with that key only while the running copy is that executable; any other copy (installed another way, run from source, or replaced since) is told that OmniWarrant has no record of a check, because nothing is checked when it starts. Nothing new is sent anywhere.

### Changed

- The project is renamed OmniWarrant: the `omniwarrant` command, the package name, the data folder (`~/.omniwarrant`), the environment variables (`OMNIWARRANT_*`), the interface text and the documentation.

- Tests that Windows cannot run (shell scripts, the macOS and Linux installer, automatic updates, symbolic links without the right, permission bits) are now skipped for a named cause instead of failing, and the TypeScript tests also run on `windows-latest`. A chat answer no longer stays "stopped" when a save is refused for a moment on Windows.
- The automatic check for updates is off by default and is inert until the owner fills in a release repository and a signing key in `src/shared/identity.ts`. Settings > Workspace > Updates shows both values.
- Two engine tests no longer wait for real retry pauses (8 minutes) or call the real Docker command.

### Removed

- The upstream project's demo animation.
- Everything that tied the app to the upstream project's services: its update repository and signing key, its image registry, the installer event sent to its server, the hosted account and mailbox (the account settings tab, `/api/account`), the Pro page and the links to its site. Outside addresses now live in one file, `src/shared/identity.ts`, empty until the owner publishes something, and empty means the feature is off. A test fails if one of the upstream addresses or its key comes back.

### Fixed

- The engine's tests no longer error on Windows with pytest 8, which `src/harnesses/pentest/engine/pyproject.toml` still allows and which the `python` on a developer's PATH may well be (so it is what `bun run verify` and the documented command run). Three parametrized tests (the two long-command tests of the damage guard and one test of the data frames) were called by the text they feed to the code, up to 200,000 characters, and Windows refuses more than 32,767 characters in the environment variable that pytest keeps the running test's id in, so the cases of the two long-command tests errored in setup and again in teardown. Their cases now have names. No test was removed or loosened and every case runs the same command as before; `src/harnesses/pentest/engine/tests/test_test_ids.py` fails when a test id of a run is longer than 1,000 characters. This change touches tests only.

### Security

- The shell guard reads each command in several forms (quotes and backslashes removed, URL-decoded, SQL comments removed, escape codes decoded) and reads the commands hidden inside it (`bash -c`, `eval`, here-documents, `$( )`, base64 and hex text) up to three levels deep. New rules refuse recursive removal of the root, the home folder or system folders, writes to a disk, `kill -1`, Redis flushes, Mongo drops, `find -delete`, and DELETE on a whole collection or purge endpoint. A frozen copy of the earlier rules in the tests proves that everything refused before is still refused. The guard is stricter, never looser.
- A scope entry must now be one host or host:port. An entry holding a comma, a space or a control character is refused by the engine: the proxy reads the scope as a comma-separated list, so an entry such as `x.example.com,*.com` used to reach it as a second, unchecked wildcard. This only narrows what a scope can cover.
- The Assistant can no longer change settings or start a scan without a card the person approves, and a card created after the answer read outside text carries a warning. A tool that is not on the list of tools returning only OmniWarrant's own data counts as reading outside text. No pentest safeguard was changed.
- Nothing is pulled from, or sent to, the upstream project's servers any more: no update check, no image pull, no install event, no hosted account. The traffic marker, authorization, consent, scope, pacing and non-destructive default are untouched.
- The traffic marker header is now `X-OmniWarrant-Engagement` (it carried the upstream project's name). The egress proxy still sets it on plain HTTP and replaces any value the tester sets, and the sandbox's own clients still send it inside HTTPS. No safeguard was relaxed.
- The shell guard now fails closed. A command runs only on a clear allow: a guard that raises an error, answers with something unknown or asks for an approval refuses the command, and the refusal says which rule refused it and why. Every shell of a run, workers and the engine's remote shell included, now carries the guard, and a shell that cannot carry it is not used. Refusals show in the run's activity as "Refused automatically". A request for approval inside an autonomous run is answered with a refusal, which is recorded. The guard is stricter, never looser.
- A wildcard in a pentest's scope must now sit on a domain someone can register. Entries such as `*.com` or `*.co.uk` (a top-level domain or a public suffix) are refused by the engine and by the dashboard, using one short hand-written list of suffixes, which is partial. A pentest saved earlier with such an entry is refused at start, with a message that names it. This only narrows what a scope can cover.
- The pentest Settings form's checks and the request it saves moved out of the form into `web/src/pages/pentests/pentest-draft.ts`, so that tests can reach them. The authorization check (a named authorizer and the confirmation) and the bounds of the request rate (0.1 to 100 requests per second) are the same, a request is built only for a draft that passed them, and both now have tests, including one that picks a pace and checks the number that is saved. No safeguard was relaxed.
- The Assistant's cards that create a pentest, start a run, resume one, or move a pentest's target, scope or authorizer now open the same consent dialog as the dashboard before they can run (decision 8 in `DECISIONS.md`). The dialog names the hosts and who authorized the test, and its box starts unticked each time. The server refuses such a card without the dialog's answer, with other hosts than the card names, or after the card has expired (30 minutes after it was prepared), and a card that starts or resumes a run must name the version of the pentest it was shown. A run keeps each approval given in the Assistant on its record. This only adds a step: no safeguard was relaxed.
- The shell guard (non-destructive default) now reads more of the ways a `find` can delete. Before, `-delete` was missed when a `;`, a `}`, a `]`, a redirection or a closing tag stood straight against it (`find / -delete; echo done`, `{ find / -delete; }`, a JSON or XML body that carries the command), and a `-delete` or `-exec rm` that came after a `\( ... \)` group, a `$( )` or backticks, or a quoted `|`, `&` or `)` was never reached (`find $(pwd) -delete`, `find . -regex '.*\.(log|tmp)' -delete`). The guard let all of these through. A find that stays inside /tmp or /work/ is still allowed. The guard is stricter, never looser: a frozen copy of the earlier find rule in the tests proves that everything it refused is still refused.
- The authorization record of a run (its manifest and journal, which travel in the report bundle) keeps nothing the bundle's report would not: the pentest's name, the authorizer, the reference and the words of a consent go through the masker that every view of the run uses, and the target's address is kept without a login in front of the host and without a fragment, with secrets in its path and query masked, in the journal and the manifest alike so that the two still agree. The record no longer starts again as if nothing had happened when its journal is removed from beside its manifest or when the whole record is removed from a run that had one: a run's own file now notes that a record was started for it, a record that is not there for such a run reads as Altered ("No record" is for a run from before records were kept), and a resume puts the gap in the chain. The checks that tie the manifest to the journal (how the run ended, a single start, the run's own id) now have tests that fail when one is removed. This only makes the record stricter: no pentest safeguard was relaxed.
