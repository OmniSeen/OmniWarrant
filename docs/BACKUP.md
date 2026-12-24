# Backing up and restoring your data

Your scans, findings, pentests and their evidence, chats and settings live in one folder on your machine, `~/.omniwarrant` (or the folder named by `OMNIWARRANT_HOME` or `--home`). Nothing else holds a copy: a new computer, a wiped disk or a mistake loses them. `omniwarrant backup` saves that folder to one dated archive, `omniwarrant restore` puts an archive back, and Settings > Data in the dashboard does both with buttons.

A backup never holds your keys. That is deliberate, and there is no option that changes it.

## What is in a backup, and what is not

| In a backup | Not in a backup, and why |
|---|---|
| `<data folder>/settings.json` | Saved provider keys (`<data folder>/credentials.json`): a key stays on the machine that saved it. Enter it again on another machine, or set `OPENAI_API_KEY` and the like. |
| `<data folder>/chats/`: the Assistant's conversations | The test-account passwords, one-time-code secrets and request-header values of a pentest: they are secrets. The engagement comes back **without its test accounts and headers**, with everything else it had. Add them again before running it. |
| `<data folder>/projects/`: every scanned project, its scans and the triage of its findings | Key files and account tokens (a `secret.key`, `<data folder>/account.json` and anything like them): a key never travels with the data it opens, and an account token never leaves the machine. OmniWarrant has no account, so there is no token to lose. |
| `<data folder>/library/`: the saved clients and scopes of the Scope page: who authorized a test, when, and which hosts it covers (records of what was agreed, with no secret in them) | Nothing is left out of it. |
| `<data folder>/pentests/`: every engagement (target, scope, who authorized it, rules, limits), every run record and the engine's original files for each run | The record of outbound connections, locks, logs, temporary files, the dashboard's own state, the copies kept by a data update (which hold the same secrets as the files they copy), this machine's encryption setting (`<data folder>/secrets.json`), earlier backups, the scratch folder of the pentest launcher (`<data folder>/scratch`), whatever a pentest's `runs` folder holds that is not a run (below), and any file OmniWarrant does not know: they belong to this machine and this moment. A restore never rewinds the record of what left the machine, and never changes how this machine keeps its secrets. |

What goes in is chosen **by name**, not by "everything except". A new kind of file is therefore left out until it is added on purpose to the list in `src/core/backup.ts::FOLDERS`, and an archive that names anything outside that list is refused when it is restored, so an archive cannot plant a key, a lock or the dashboard's state in your folder.

**A run that stopped while it started leaves nothing in a backup.** To start a run, OmniWarrant writes the engagement with its test accounts and the model key where the engine's container can be given them, and removes them once they are copied in. A program killed in those few seconds (a crash, a power cut) leaves them on disk. They are written in `<data folder>/scratch`, which no backup holds, the next start removes what a process that is gone left there, and a backup takes from a pentest's `runs` folder only what begins with a run's id (`<run id>.json`, `<run id>/`, `<run id>.authorization/`), so the same files left there by an older version are not taken either; the backup names the folder it left out. A backup made by an older version that does hold them is read and checked as before, and a restore does not write them back.

**The evidence is in the archive as the engine wrote it.** A run's original files hold what a replay needs, session cookies and tokens the tester picked up included (`docs/ARCHITECTURE.md` explains why). Treat a backup like the data folder itself: keep it private, and do not send it to anyone you would not send your pentest results.

## Making a backup

```text
omniwarrant backup                    one backup, in <data folder>/backups, keeping the newest 10
omniwarrant backup --keep 3           keep the newest 3 instead
omniwarrant backup --to D:\Backups    write it there instead (the folder is made if it is missing)
omniwarrant backup list               the backups in the folder: name, date, size
```

- **Dated and named for its time**: `omniwarrant-backup-20261220T101530Z.tar.gz` (UTC). Two in the same second get `-2`. An existing file is never replaced.
- **Rotation**: after a new backup is made and checked, the oldest backups beyond `--keep N` are removed (a whole number from 1 to 1000). Only files with this program's names for backups are ever removed, and the backup just made is never one of them. The copy a restore keeps first (below) is not a backup in this sense and is never removed by rotation.
- **Integrity**: the archive is written beside its name (`.partial`), then read back from the start and checked, file by file, against the size and SHA-256 recorded in it; only then is it given its name. A backup that does not read back is deleted and the command fails.
- **Owner only**: the archive is created readable by its owner only (mode 600 on macOS and Linux), in `<data folder>/backups`, which is made owner-only. Windows has no such modes: the folder's inherited permissions apply there, as for the rest of the data folder. If you choose `--to`, you choose where the file lands; the file itself is still created owner-only.
- **Not while something is writing**: a backup is refused while a scan or a pentest runs, because the files would not hold one moment. A scan is recognised by its lock file whichever program runs it; a pentest by the dashboard that runs it. The command asks every dashboard of this data folder, on this machine only: the one on the saved port and each one that keeps a state file (`<data folder>/dashboard-<port>.json`) in the data folder, so a dashboard started with `omniwarrant --port 7001` is seen too, although neither command takes a `--port`. The refusal says which.
- **Nothing starts while it works**: the other way round, while a backup or a restore works (from the dashboard or from a terminal, in any process: each holds `<data folder>/backup.lock` from before it asks what is running until it is done), a scan, a pentest run (new or resumed) and an Assistant answer are refused with the reason, and write nothing. A restore would replace the folders under them, and a backup would read files that are changing.
- **Never inside what it saves**: `--to` cannot name a folder inside `<data folder>/chats`, `projects`, `pentests` or `library`.

## Restoring

```text
omniwarrant restore omniwarrant-backup-20261220T101530Z.tar.gz          check it, say what it would do, change nothing
omniwarrant restore omniwarrant-backup-20261220T101530Z.tar.gz --yes    do it
omniwarrant restore D:\Backups\omniwarrant-backup-20261220T101530Z.tar.gz --yes
```

The argument is a file, or the name of a backup in `<data folder>/backups`. Without `--yes` the command reads the whole archive, says that it is intact (or why not), says when it was made and what it holds, and stops.

With `--yes`, in this order:

1. **Everything is read and checked first**, into a hidden folder inside the data folder. A damaged, truncated or tampered archive, one whose files do not match its checksums, one that holds a file outside a backup's layout (or a name such as `../x`, `C:\x`, `con` or a link), and one that holds more than it says it does, are all refused, and nothing has changed.
2. **A newer archive is refused.** If the archive, or any file in it, was written by a newer OmniWarrant than this one (`DATA_VERSION` in `src/core/migrations.ts`), nothing changes: use that OmniWarrant. An older archive is brought up to this version's formats where it sits, with the usual copy ending in `.bak` beside each file it converts, so the folder is never left in a state this program refuses to start on.
3. **What is here is kept first**, as `omniwarrant-before-restore-<time>.tar.gz` in `<data folder>/backups`, read back and checked like any backup. Unlike a backup it **keeps the test accounts and header values** of your pentests, because it is what you go back to: `omniwarrant restore <that file> --yes` undoes the restore, secrets included. It never holds a saved provider key. It stays in your data folder; delete it when you no longer need it. If it cannot be kept, nothing is restored.
4. **The folders are swapped in**, a name at a time (settings, chats, projects, pentests, the library of saved scopes, the data-version marker). If one move fails, for example because another program has a file open, the moves before it are undone and nothing is lost.

Reading the archive and keeping the copy take time, so the restore asks what is running **three times**: when it starts, once the archive is staged (before the copy of what is here is made), and right before the swap. If a scan, a pentest run or the Assistant has started meanwhile, or a dashboard has been started from another terminal, it stops there with nothing changed, and removes the copy it made for this restore (nothing was replaced, so there is nothing to go back to).

A restore **replaces** the scans, findings, pentests, chats and settings: afterwards the folder holds what the archive held, nothing that was added since. It never touches `<data folder>/credentials.json`, a key file, the record of outbound connections, the dashboard's state or any other file outside the backup's layout.

**It starts nothing and authorizes nothing.** A restored engagement keeps the authorization record it was saved with, and a run, new or resumed, still starts only from the consent dialog, with its box ticked each time. A run record that was left "running" reads as interrupted, as after any other stop.

A restore is refused while a scan or a pentest runs, or the Assistant is answering. From the terminal it is also refused while a dashboard of this data folder is running, even an idle one and on whichever port, since the dashboard would keep writing to the data being replaced: stop it with `omniwarrant dashboard stop` (the refusal names the command for a port that is not the saved one, such as `omniwarrant dashboard stop --port 7001`), or restore from Settings > Data in the dashboard.

Restoring does **not** need the data folder to be readable by this version: it is one of the ways out of a folder that a newer OmniWarrant wrote (the safety copy keeps it) or that is damaged. It also works on a computer that has no data folder yet. Copy the archive over, install OmniWarrant, run `omniwarrant restore <file> --yes`, then enter your provider keys and the test accounts of your pentests.

## Settings > Data

The Data tab in Settings has a **Back up now** button, the list of backups in `<data folder>/backups` with a **Restore…** button on each, and the same list of what is left out. Restore reads the archive through first and shows what is in it; the button stays disabled until you tick that you know the data on this machine is replaced, and the box starts empty every time the dialog opens. The dashboard only ever restores a backup named from its own folder; to restore an archive from another machine, copy it into that folder (the tab names it) or use the terminal. After a restore, reload the dashboard.

## Keys, encrypted data and the key

A backup holds your data and never your keys, and that has a consequence worth knowing. **Data that is encrypted needs its key.** When encryption of saved secrets is on (`omniwarrant secrets enable`), the key is kept outside the data folder, in a `secret.key` file in your configuration folder or in the `OMNIWARRANT_SECRET_KEY` variable, so a backup of the folder cannot carry what opens it. The run traces that encryption seals (`<run folder>/transcript.jsonl`, `<run folder>/proxy-log.jsonl` and `<run folder>/exchanges.jsonl`) are put in a backup as they are, sealed. An archive of sealed data restored without its key cannot be read: that is the point of keeping them apart, and it is why the key has to be kept somewhere safe on its own. Copy the key somewhere safe, apart from the archive, when you set encryption up; if it is lost, the sealed values must be entered again. To read a backup's sealed traces on another machine, give that machine the same key.

A restore never changes this machine's encryption setting or key. If encryption is on here, traces restored from a backup that was made while it was off are readable text again: `omniwarrant secrets status` says so, and `omniwarrant secrets enable` seals them.

For the same reason a restored pentest has no test accounts, and a restored machine has no provider keys: each is entered again, where it belongs.

## The archive

The file is a gzip-compressed tar that OmniWarrant writes and reads itself (no `tar` program is needed, which matters on Windows), so any tar tool can open it to look inside: `tar -tzf <archive>`. It holds `<archive>/omniwarrant-backup.json` (what the archive is: format, date, program version, data version, counts), then each file as `data/<path in the data folder>`, then `<archive>/omniwarrant-checksums.json` (the size and SHA-256 of every file and of the description). Only plain files are in it, never a link or a folder entry. Restore from the program rather than by extracting by hand: extracting skips every check above.

## Where it is in the code

- `src/core/backup-archive.ts`: the archive's writer and reader, the checks, and the rule for a name that is safe to create anywhere (`pathProblem`).
- `src/core/backup.ts`: what goes in (`FOLDERS`), the engagements without their test accounts, rotation, the refusal while something runs, the staged and swapped restore, and the question that what starts work asks first (`src/core/backup.ts::refuseNewWork`).
- `src/shared/backup.ts`: the names, the sentences and the list of what is left out, shared by the terminal and Settings.
- `src/cli/backup.ts`: the two commands, and the look at every dashboard of the data folder. `src/server/backups.ts`: `GET /api/backups`, `POST /api/backups`, `/api/backups/inspect` and `/api/backups/restore`. `web/src/pages/DataTab.tsx`: Settings > Data.
- Tests: `tests/backup-archive.test.ts` (the format, damage, hostile names), `tests/backup.test.ts` (what is in and out, rotation, refusals, restore and its undo), `tests/backup-cli.test.ts`, `tests/backup-dashboards.test.ts` (a real dashboard on a port that was never saved), `tests/backup-workspace.test.ts` (what starts while a backup or a restore works), `tests/backup-scratch.test.ts` (what a killed run leaves, and that no backup holds it), `tests/backup-server.test.ts` and `tests/backup-view.test.ts`.

Nothing here connects to anything: a backup and a restore read and write files on this machine and ask the dashboard of this machine whether it is busy.
