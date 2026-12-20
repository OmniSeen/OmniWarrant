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

### Changed

- The project is renamed OmniWarrant: the `omniwarrant` command, the package name, the data folder (`~/.omniwarrant`), the environment variables (`OMNIWARRANT_*`), the interface text and the documentation.

### Removed

- The upstream project's demo animation.

### Security

- The traffic marker header is now `X-OmniWarrant-Engagement` (it carried the upstream project's name). The egress proxy still sets it on plain HTTP and replaces any value the tester sets, and the sandbox's own clients still send it inside HTTPS. No safeguard was relaxed.
