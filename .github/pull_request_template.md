## What

<!-- One paragraph: the problem and the change. -->

## Why

<!-- The issue or the behavior this fixes. Write "none" when it is a refactor. -->

## Tests

<!-- The commands you ran and their result. Say which tests are skipped and why. Tests use fakes: no real network service, paid model API or container engine. -->

## Behavior change

<!-- What a user will notice. Write "none" when nothing changes. -->

## Safeguards and outbound connections

- [ ] This change does not remove, weaken, bypass or make optional any pentest safeguard (see `docs/PENTEST-SAFEGUARDS.md`), and adds no setting, flag or environment variable that turns one off. If it touches one, it is listed under Security in `CHANGELOG.md`.
- [ ] It adds no outbound connection, or the connection is opt-in, off by default, logged locally and covered by a test that fails if it is on by default.
- [ ] No secret, key, token or local scan data is committed or logged.

## Housekeeping

- [ ] This pull request is one coherent change. If it depends on another one, I linked it above.
- [ ] `CHANGELOG.md` has an entry under `[Unreleased]`.
- [ ] The documents under `docs/` still match the code (`bun test tests/docs.test.ts`).
