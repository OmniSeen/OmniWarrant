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

### Changed

- The project is renamed OmniWarrant: the `omniwarrant` command, the package name, the data folder (`~/.omniwarrant`), the environment variables (`OMNIWARRANT_*`), the interface text and the documentation.

### Removed

- The upstream project's demo animation.

### Security

- The traffic marker header is now `X-OmniWarrant-Engagement` (it carried the upstream project's name). The egress proxy still sets it on plain HTTP and replaces any value the tester sets, and the sandbox's own clients still send it inside HTTPS. No safeguard was relaxed.
- The shell guard now fails closed. A command runs only on a clear allow: a guard that raises an error, answers with something unknown or asks for an approval refuses the command, and the refusal says which rule refused it and why. Every shell of a run, workers and the engine's remote shell included, now carries the guard, and a shell that cannot carry it is not used. Refusals show in the run's activity as "Refused automatically". A request for approval inside an autonomous run is answered with a refusal, which is recorded. The guard is stricter, never looser.
- A wildcard in a pentest's scope must now sit on a domain someone can register. Entries such as `*.com` or `*.co.uk` (a top-level domain or a public suffix) are refused by the engine and by the dashboard, using one short hand-written list of suffixes, which is partial. A pentest saved earlier with such an entry is refused at start, with a message that names it. This only narrows what a scope can cover.
- The pentest Settings form's checks and the request it saves moved out of the form into `web/src/pages/pentests/pentest-draft.ts`, so that tests can reach them. The authorization check (a named authorizer and the confirmation) and the bounds of the request rate (0.1 to 100 requests per second) are the same, a request is built only for a draft that passed them, and both now have tests, including one that picks a pace and checks the number that is saved. No safeguard was relaxed.
- The Assistant's cards that create a pentest, start a run, resume one, or move a pentest's target, scope or authorizer now open the same consent dialog as the dashboard before they can run (decision 8 in `DECISIONS.md`). The dialog names the hosts and who authorized the test, and its box starts unticked each time. The server refuses such a card without the dialog's answer, with other hosts than the card names, or after the card has expired (30 minutes after it was prepared), and a card that starts or resumes a run must name the version of the pentest it was shown. A run keeps each approval given in the Assistant on its record. This only adds a step: no safeguard was relaxed.
