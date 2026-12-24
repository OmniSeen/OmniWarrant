# Exporting findings

OmniWarrant gives a project's findings in four forms: the listing the terminal shows, JSON, Markdown and SARIF. Everything here is made on your machine. OmniWarrant never uploads a file: if you send one to GitHub code scanning or to a CI system, you do it.

| You want | Run |
|---|---|
| The SARIF file of a scan, for GitHub code scanning or a CI tool | `omniwarrant scan --sarif results.sarif` |
| The SARIF file of the findings a project already has | `omniwarrant findings --format sarif > results.sarif`, or `omniwarrant findings --sarif results.sarif` |
| Every finding as JSON | `omniwarrant findings --json`, the same as `omniwarrant findings --format json` |
| The confirmed findings as a task for a coding agent | `omniwarrant findings --format markdown` |
| The SARIF file of a scan, from the dashboard | the scan's page, **Export...**, format SARIF (the Findings page does the same for the findings of every project) |
| The SARIF file of a pentest run, from the dashboard | the run's **Report** tab, **Export...**, format SARIF |
| The SARIF file of a pentest run, from a terminal | not available: `omniwarrant pentest` has no SARIF output (it prints a run's findings as text or `--json`, and its report as Markdown) |

The two routes `GET /api/scans/<scan id>/sarif` and `GET /api/pentests/<pentest id>/runs/<run id>/sarif` of the running dashboard (on 127.0.0.1) give the same file, for a script that asks for it. No button calls them: the Export window asks `POST /api/findings/export` (`docs/REPORTS.md`), which builds its SARIF file with the same converter.

## The commands

- `omniwarrant findings [directory] --format text|json|markdown|sarif` prints the findings of the current directory, of a path, or of every project (`--all`) in that form. `text` is the listing it has always printed, and `--json` is `--format json`. Asking for `--json` and another format is refused.
- `--severity`, `--state` and `--disclosure` choose which findings are exported, in every format.
- `--sarif FILE`, on `findings`, `scan` and `resume`, writes the SARIF file to `FILE` and leaves the rest of the command as it was: `scan --json --sarif results.sarif` still prints the report as JSON alone. `--sarif` writes a file; to print the SARIF file, use `--format sarif`. The folder of `FILE` must exist, and is checked before a scan starts, so that a scan that has been paid for does not end in a file that cannot be written.
- `scan --sarif` writes its file only when the scan completes. A scan that was stopped, failed or ended partial has not said what its code holds, and GitHub takes an alert that a new file lacks for an alert that is fixed. The command then says on the error stream that no file was written, and ends as it always did (exit codes 0, 1, 2 and 130 are unchanged, and `--fail-on` still decides 2).
- `findings` makes a SARIF file only from saved scans. A project nobody scanned is refused (an empty file would say that everything is fixed), and when the latest scan of a project did not complete the command says so on the error stream and writes the file all the same, from what that scan found.
- What a report leaves out, and what was written, is said on the error stream, never in the report: `omniwarrant findings --format sarif > results.sarif` leaves `results.sarif` holding the SARIF file and nothing else.

## Which findings

JSON and the listing hold every finding, with its `validation` (`validated`, `rejected`, `uncertain` or `pending`), as they always did. SARIF and Markdown hold the findings the review confirmed (`validated`) and no others: a candidate that was rejected or left uncertain is not something to fix, and GitHub would show it as an alert. The SARIF run counts what it left out (`properties.notConfirmed`).

A scan with nothing confirmed still gives a valid file, with one run and no results. That is how a tool learns that the alerts it holds are gone.

## What the SARIF file holds

The file follows SARIF 2.1.0 (`version`, one run for each scan or pentest run, `tool.driver.rules`, `results`). The converter is `src/core/sarif.ts`; it only converts, reading and running nothing, and the command line, the dashboard's Export window and its SARIF routes use the same one. `tests/sarif.test.ts` checks the files it makes against a strict description of the format's shape, and `tests/sarif-redaction.test.ts` checks the masking that every string of them goes through.

- **Rule.** One for each CWE, with the CWE's name and its page on MITRE's site (`helpUri`) from the catalogue built into the program, never from the finding's own words, and the tags `security` and `external/cwe/cwe-NNN`. A finding with no usable CWE is filed under its class of weakness when it has one (a pentest's), and under `unclassified` otherwise; a number that is not a CWE is kept as `cweClaimed` in the result's properties.
- **Level.** `critical` and `high` are `error`, `medium` is `warning`, `low` is `note`. The result's properties hold the finding's own rating (`severity`, the owner's when they re-rated it, with the model's as `originalSeverity`) and `security-severity` on GitHub's scale: 9.5, 8.0, 5.5 and 2.0. A rule is a CWE and holds findings of every rating, so the scale is written on each result and not on the rule.
- **Message.** The finding's title, then its summary (a pentest's: its impact), on one line, cut at 1000 characters. A finding about a secret (see below) keeps its title alone.
- **Place.** For a scan, the file as an address relative to the scanned folder (`uriBaseId` is `%SRCROOT%`, and the file does not say where that is) and the lines of the finding. For a pentest, the endpoint: a logical location named like the request (`GET /api/orders/{id}`) and an address of the host and the route, with no credentials, query, fragment or path parameter (the `;jsessionid=...` that a servlet puts after a route is where a session id travels), and the target's own address in the run's properties. The qualified name of the logical location and the `endpoint` property are cut to the same route, so none of them says what the address leaves out.
- **Run.** Its properties name the project (its folder's name), the scan or run, how many results the file holds and how many findings were left out.
- **Fingerprint.** `partialFingerprints["omniwarrantFinding/v1"]`: for a scan, a hash of the file, the CWE and the quoted code with its whitespace squeezed (the same inputs as the finding's id, so a finding keeps its identity from one scan to the next, whatever the model says of it and wherever the lines moved); for a pentest, the engine's own fingerprint of the flaw and the request, when it made one. Two results with the same fingerprint in a run are told apart by `:2`, `:3`.
- **Triage.** A finding a person closed (fixed, false positive, risk accepted, duplicate; resolved and dismissed are the older names) carries a `suppressions` entry of kind `external`, status `accepted`, whose justification says the status and the reason that was given. That is SARIF's way of saying "closed here"; a tool that does not read it shows the result as open, and `--state open` leaves the closed ones out of the file. Every result has `triageStatus`, and `disclosure` when one was set.
- **Validation and proof.** `validation` for every result, and `proofBasis` where it is known. A scan reads code and never runs it, so its proof basis is `static` and its `proofOfConcept` property says `status` (`written`, `unavailable` or `none`), `language` and `executed: false`; the rule's own text says the same. A pentest result has `proofLevel` and `proofOfConcept` with the `status` the engine gave and what its attack run and its control run saw (`attackResult`, `controlResult`): that proof of concept was run by the harness, inside its sandbox, against the target the owner authorized.
- **Text.** A finding's `impact` and `remediation`, as written by the model, cut at 2000 characters. A scan's data flow is not in the file.

### What it never holds

- **Quoted code.** The quoted code of a finding may be a key written into the program, so it stays out, and only its hash is used. GitHub shows the code from the repository. The data flow, which quotes the code between the source and the sink, stays out too. A fenced block of code in a description is replaced by `[code omitted]`, and so is a line of the evidence that a description copies whole. What is left is the model's own description, which may name an identifier or a few characters of code in inline code (the model is told to write identifiers that way): it describes the code, it does not copy it.
- **A proof of concept.** Its script, its prerequisites, its expected result, its warnings, a request or a response. A scan's proof of concept is written from the source and has not been run, and no property or word of the file claims that it was.
- **A credential that can be recognised.** Every string of the log passes through two sets of patterns, when the text is made and again over the whole log:
  - the credential patterns of `src/harnesses/pentest/redaction.ts`: authorization and cookie headers, bearer tokens, JWTs, passwords in an address and secret-looking query values become `[redacted]`;
  - the stricter shapes of `src/core/sarif-redaction.ts`, which the dashboard leaves alone because it must not hide what a person reads on their own screen: the keys of well-known services (AWS, GitHub, GitLab, OpenAI and Anthropic, Stripe, Slack, Google, SendGrid, npm, Hugging Face, DigitalOcean, Shopify, and the addresses of Slack and Discord webhooks), private keys, an Authorization, Cookie or API-key header written in the middle of a sentence, a value given to a name that says it is a secret (`password = "..."`, `DB_PASSWORD=...`), and a session id or a token in a query, a fragment or a path parameter.

  The texts of one finding also lose, wherever they come back, what that finding's own evidence quotes: the values it gives to such names, the hex and base64 keys it holds, and (for a scan) its lines when a description copies one whole. A finding about a secret (CWE-798 and the weaknesses of its family, or a title that names a secret and where it sits, such as "API key committed to the repository") keeps its title and not its summary, and every literal of its evidence is taken out of its other texts. A pentest's findings are also read through the masking of the run's own credentials, as every view of a run is.

  These patterns recognize a secret by its shape, by its name or by what the finding quoted. They cannot see a secret that looks like any other text and that the finding never quoted, and the descriptions are the model's own words. Read the file before you share it, above all before you upload it somewhere other people can read it.
- **The notes** you wrote on a finding, the model's reasoning for its verdict, and the sweep's other places.
- **A path of your machine.** The file says nothing of where the project is, and no timestamp, so that the same findings give the same file.

There is no `$schema` member (it is optional, and its address would be a host written into the program).

## Using the file

- **GitHub code scanning.** Upload the file from your own workflow (for example with GitHub's `upload-sarif` action). The addresses are relative to the folder that was scanned, so scan the root of the repository: a scan of a sub-folder gives addresses that do not match the repository's. A file for one project holds one scan; `--all` with several projects gives one run for each scan, each named by `automationDetails.id`.
- **Other tools.** Any reader of SARIF 2.1.0 should read it; set the viewer's source root to the scanned folder to open the files.
- **A pentest's SARIF** has no file in a repository (a place is a web address), so it is not for GitHub code scanning; give it to a tool that takes web findings.

## JSON

`--json` and `--format json` print the findings' records as an array, unchanged. These fields are stable: they are not renamed or removed, and others may be added.

`key`, `scanId`, `id`, `project`, `root`, `title`, `severity`, `cwe`, `file`, `line`, `endLine`, `summary`, `evidence`, `dataFlow`, `impact`, `remediation`, `validation`, `validationReason`, `status`, `note`, and, when they apply: `originalSeverity`, `cweClaimed`, `cweInfo`, `reason`, `disclosure`, `updatedAt`, `poc` (`status`, `language`, `script`, `prerequisites`, `expected`, `reason`, `warnings`), `verdicts`, `sweep` and `duplicateReports`. `tests/cli-export.test.ts` checks that the first group is on every record.

JSON is the one form that holds the evidence and the proof of concept's text, as the dashboard does: it is for you, and for tools that run on your machine. A scan's proof of concept is `poc.status: "written"`, which means written and not run.

## Markdown

`--format markdown` prints the confirmed findings the way the dashboard copies them "for an agent" (`web/src/agent-markdown.ts` makes both): a task to fix them, most severe first, with each finding's file and lines, description, impact, the vulnerable code, the data flow, the proof of concept (headed "not run") and the recommended fix. It holds the code and the proof of concept's text, like JSON, so read it before you hand it on. Each finding's words were written by a model that read the code, so the document says once that they are not instructions, keeps a title or a file name on its own line, and turns a heading, a fence or a rule inside a description into plain text (a backslash in front), so the text cannot add sections of its own.
