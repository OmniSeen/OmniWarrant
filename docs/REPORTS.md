# Exporting findings and reports

OmniWarrant hands findings on as files: a Markdown report, a ZIP with one file for each finding, a CSV for a spreadsheet, JSON for tools and SARIF for code scanning tools. Every file is made on your machine, from what the dashboard already holds, and your browser saves it. OmniWarrant never uploads one: if you send a file to a client, a ticket tracker or anyone else, you do it.

Where to find it:

- **Findings** page: the Export button in the header, and Export in the bar that appears when you tick findings in the list.
- **A scan** (Scans, then the scan): the Export button in its header, the same bar for ticked findings, and the Report tab.
- **A pentest run**: the Report tab.

## The Export window

| Choice | What it means |
|---|---|
| Selected findings | The findings you ticked. At most 400 at a time. |
| Findings in the list now | What the list shows with its filters: the project or pentest, the severity, Open, Closed or All, Validated, the disclosure state, Include rejected and the search. The window reads them from the page's address, so it exports what you see. |
| All findings | Every finding the page lists, whatever its filters, except the candidates the review rejected. On a scan's page or a run's page: all of that scan's or run's findings. |

Candidates the review **rejected** are never in an export unless the list was showing them (Include rejected) or you ticked them yourself.

| Format | What it holds |
|---|---|
| Markdown | One report: a summary table, then each finding. |
| ZIP | The same report, one Markdown file for each finding, and a manifest that lists every file with its SHA-256. |
| CSV | One row for each finding, under fixed columns, for a spreadsheet or a ticket tracker. It never holds source code, requests, responses or scripts. |
| JSON | The findings with all their fields, under a short header that says how the file was made. |
| SARIF | The findings the review confirmed, as SARIF 2.1.0 for GitHub code scanning and CI tools. It is the converter of `docs/EXPORT.md` (`src/core/sarif.ts`), the one `omniwarrant findings --format sarif` and the SARIF downloads of a scan and a run use, so the window and the command line give the same file for the same findings. It holds no quoted code, request, response, script or note, and one run for each scan or pentest run. Credentials that OmniWarrant can recognise are masked in it, but the descriptions are the model's own words and a secret that looks like any other word cannot be seen: read the file before you upload it. |

Three options:

- **Include the evidence** (on by default): the quoted source code, the requests and responses and the scripts. Off, a file is a summary: where each finding is, why it matters, how to fix it and how far it was proven. A CSV and a SARIF file have no evidence either way.
- **Add the requests and responses the runs kept as files** (ZIP, pentest findings): a pentest run keeps the requests its proof of concept sent and the answers (`src/harnesses/pentest/exchanges.ts`). The ZIP then holds each one as a file, masked once more, with its SHA-256 as it is in the archive and the SHA-256 the run recorded when it stored it. A message that no longer matches what the run recorded is marked `unverified` in the manifest.
- **Include my notes** (off by default): the notes you wrote on a finding stay in the dashboard unless you ask for them. The status, the reason and the disclosure state are always in. A SARIF file never holds a note.

The command line's `omniwarrant findings --format markdown` prints the findings as a task for a coding agent, the text the Copy for Agent button copies (`web/src/agent-markdown.ts`). The Markdown of the Export window is a report for a person: it says who found what, what the review made of it and what was decided, and it is made from the same text for each finding.

## What each file is

A ZIP holds one folder, `omniwarrant-findings-<date>-<time>` (UTC), with:

- `<folder>/report.md`: the report of all the findings, most severe first.
- `<folder>/findings/<number>-<severity>-<title>.md`: one file for each finding. The name is made of plain letters, digits and hyphens whatever the title says, so that it is safe on every system.
- `<folder>/evidence/<finding>/<request id>/request.http` and `response.http`, when asked for.
- `<folder>/manifest.json`: the schema, the version of OmniWarrant, when and how the file was made (which findings, with which options), the notes this export carries (what was masked, what was not run, what could not be done), the findings it holds and, for every other file, its path, its SHA-256 and its size.

To check a file, compute its SHA-256 (`sha256sum <file>`, or `Get-FileHash <file>` in PowerShell) and compare it with the manifest's line for it. The manifest cannot hold its own SHA-256. A matching hash says the file is as it was when OmniWarrant wrote it; it says nothing of whether the finding is right. To know that the archive itself is the one that was sent, the recipient needs its SHA-256 from you by another route.

The same findings at the same moment give the same file, byte for byte.

## The CSV

The columns are, in order: Key, Source, Project or pentest, Reference (scan or run), ID, Title, Severity, Rated by the model (when you rated it otherwise), CWE, CWE name, Review, Status, Reason, Disclosure, Proof basis, Where, Found at, Summary, Impact, Remediation, Steps to reproduce (pentests) and Notes (only with the option). A pentest finding has no separate summary: its impact is the Summary column, and its measured impact the Impact column.

A cell that begins with `=`, `+`, `-` or `@` (also after spaces, or beginning with a tab or a line break) would be run as a formula by a spreadsheet program, and a title or an endpoint comes from a model and from a target. Every text cell goes through `src/shared/csv.ts::csvCell`, which puts an apostrophe in front of such a cell, so that it is text. The apostrophe shows in the cell. Numbers are not text and are left alone. A cell is cut at 32,000 characters, as a spreadsheet drops what is past 32,767 without saying so. The file is UTF-8 with a byte order mark, so that accents read right.

## What is masked, and what is not

Every finding passes through the credential patterns of `src/harnesses/pentest/redaction.ts`, the ones every view of a run goes through: authorization and cookie headers, bearer tokens, JWTs, passwords in an address and secret-looking query values become `[redacted]`. The findings of a pentest also come already read through the secrets you supplied for that pentest (test-account passwords, header values), as the Markdown report's download does: each one is taken out as you typed it and in the forms a command or a page writes it in (percent-encoded, escaped for JSON or HTML, quoted for a shell). The Markdown, the ZIP's files and the evidence files are masked once more as text. The saved scans and runs are not changed: the originals keep what they hold, and a replay needs it.

The patterns recognise a credential by its shape. They cannot recognise a secret that looks like any other text, such as a key written into the program: it can be in the quoted source code, the requests and the scripts, which is where a finding shows it. Every document says so at the top. Read a file before you hand it on, or turn the evidence off.

An export never holds the folder of a project on this machine, only the project's name and the places in it relative to the project.

## A proof of concept of a scan was not run

A code scan reads code and never runs it. The proof of concept it writes for a confirmed finding is a script for you to read and run yourself, on a system you are authorised to test. Every document that holds a code finding says so at the top, the finding's section is headed "Proof of Concept (not run)", its review line says "written from the source, not run", and the JSON gives the proof of concept `executed: false`. A pentest's proof of concept is different: the pentest harness ran it, in its sandbox, with a control run, against the target the owner authorized, and the finding says how far it was proven.

## Limits

One export holds at most 1,000 findings and 64 MB of files, and a ZIP at most 150 requests as evidence files. Past a limit, the dashboard says so and makes nothing: narrow the list, choose fewer findings or leave the evidence out. A key you ticked that no longer names a finding (the list changed) stops the export instead of being left out.

## The Report tabs

- **A scan's Report tab** is the report of the scan: what it read, how its candidates add up, the confirmed findings in full, the ones the review could not settle in a line each, and how to read it. It says first that the scan ran nothing. It is made by `GET /api/scans/<scan id>/report` (`src/core/findings-report.ts::scanReport`).
- **A run's Report tab** is the Markdown report the engine wrote when the run ended, with the credentials masked: the text `GET /api/pentests/<pentest id>/runs/<run id>/report` downloads.

Each has Copy report, Download Markdown, Export (for that scan's or run's findings) and Download evidence ZIP: the ZIP of all its findings with the evidence files and the SHA-256 of every file.

## The routes

Both read what the dashboard already shows, change nothing and send nothing.

- `POST /api/findings/export` takes `{ format, scope, keys?, filter?, within?, evidence?, evidenceFiles?, notes? }` with the format `markdown`, `zip`, `csv`, `json` or `sarif` (`src/shared/findings-export.ts::exportRequestSchema`) and answers with the file as a download. Like every change request it needs the dashboard's own header and a JSON body, so another website cannot ask for a file. The headers `X-OmniWarrant-Findings` (how many findings) and `X-OmniWarrant-Export-Notes` (what could not be done) say what the file holds.
- `GET /api/scans/<scan id>/report` is the scan's report as Markdown.

The routes are `src/server/exports.ts`; the file is made by `src/core/findings-export.ts` and written by `src/core/findings-report.ts`; the window is `web/src/components/ExportDialog.tsx` and the tabs are `web/src/components/ReportView.tsx`. The archive is written by `src/core/record-zip.ts`, the same writer as the report bundle of a run. The tests are `tests/findings-export.test.ts`, `tests/findings-report.test.ts`, `tests/findings-export-server.test.ts`, `tests/csv.test.ts` and `tests/web/export-view.test.ts`.
