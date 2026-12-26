# NOTICE

OmniWarrant is a derivative work of **OpenHack**.

## OpenHack

| | |
|---|---|
| Project | OpenHack, https://github.com/openhackai/OpenHack |
| Copyright | Copyright (c) 2026 OpenHack |
| Taken at | tag `v2.1.1`, commit `886bff26e9b5b6ef49705d16b48f4e1a0ed98a5f` (2026-12-18) |
| License | GNU Affero General Public License, version 3 only (AGPL-3.0-only). Full text in [LICENSE](LICENSE). |

The first commit of this repository contains OpenHack v2.1.1 unmodified: its git tree hash, `85463bc7c156f1aa2c5c7deaacef0b0c0f2ed245`, is the same as the upstream tag. Every change made afterwards is recorded in the git history.

OpenHack releases up to v2.0.0 were published under the MIT License. The code in this repository comes from v2.1.1 and is licensed under AGPL-3.0-only, as is this project as a whole.

## Third-party components

Components bundled by OpenHack keep their own licenses. They are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and under [licenses/](licenses/).

## Other sources

Code, text or skills taken from another project are listed here with their origin, version and license, in the same commit that adds them. The reference projects are ARTEX (AGPL-3.0) and Norma (Apache-2.0); no code of Norma has been copied, and the entries below that name it record ideas only.

### The API playbook (ARTEX, reverse-skill)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/assets/api_security.md` |
| Taken from | ARTEX, `skills/api-security/SKILL.md`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| Which adapts | the `api-security` playbook of reverse-skill, https://github.com/zhaoxuya520/reverse-skill, MIT License (ARTEX credits it in that file) |
| What was taken | The ten phases and the checks inside each of them. The text was rewritten for OmniWarrant, and some sentences stay close to the original. Removed because the sandbox does not have them: kiterunner, Burp Autorize, AuthMatrix, `diff_identity`, and the tools that file lists only as references (Vespasian, Entropy, Escape DAST, FireTail, api.sh). Added: the traffic marker, the scope, the limits of OmniWarrant's rules of engagement, and notes on how this sandbox's proxy and command guard behave. No scanner is named. |

The permission notice of the MIT License, which reverse-skill is published under, applies to what came from it:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The copyright line of reverse-skill is the one in its own LICENSE file. This repository does not hold a copy of that file, so the line is not reproduced here: add it before publishing.

### The interface translation layer (ARTEX, i18n)

| | |
|---|---|
| Files here | `web/src/i18n/translate.ts`, `web/src/i18n/index.ts`, `scripts/i18n-check.ts` |
| Taken from | ARTEX, `web/src/i18n/index.ts` and `web/scripts/check-i18n.mjs`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The design: the English sentence is the key, a missing entry falls back to the key, `{name}` placeholders, a lookup on the dictionary's own properties only, the language read once when the module loads and changed by saving it and reloading, and a check that every literal `t("...")` has an entry in the dictionary, that placeholders match and that no entry is dead. The code was written again for OmniWarrant: the language is chosen in Settings > Workspace and kept in this browser, there is no detection from the browser's language (English is the default), `msg()` and `tRich()` were added, the check reads the files with its own scanner instead of the TypeScript compiler, and it also checks the order of the file. ARTEX's translation files were not taken: `fr.json` was written for OmniWarrant's own sentences. |

### The CWE and WSTG catalogues (ARTEX, knowledge pack)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/assets/knowledge/cwe.json`, `wstg.json`, and the licence texts `licenses/CWE-TERMS.txt` and `licenses/WSTG-LICENSE.txt` beside them |
| Taken from | ARTEX, `knowledge/data/cwe.json`, `knowledge/data/wstg.json`, `knowledge/licenses/CWE-TERMS.txt` and `knowledge/licenses/WSTG-LICENSE.txt`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | **Not AGPL-3.0.** The data keeps the terms of the projects it comes from, given below. The rest of this repository stays AGPL-3.0-only. |
| What was taken | The two data files as ARTEX generated them on 2026-11-24: 956 weaknesses from MITRE's CWE list (the Research Concepts view, https://cwe.mitre.org/data/csv/1000.csv) and 133 tests from the OWASP Web Security Testing Guide (https://github.com/OWASP/wstg, `checklists/checklist.json`). ARTEX's third file, MITRE ATT&CK, was not taken. |
| Changes | Made by ARTEX's build script, not here: each description is cut (CWE at 300 characters, WSTG at 400) and the entry says so (`truncated`); identifiers, names and links are unchanged. OmniWarrant changed no entry. It only wrote the line ends as LF. |
| Added by OmniWarrant | `sources.json` (ARTEX's manifest, with the digest of each data file added), `cwe-extra-ids.json` and `cwe-aliases.json` (kept by hand: real CWE numbers the snapshot leaves out, and common names such as "SQL injection" that point at CWE numbers), and `README.md` |

**MITRE CWE.** Copyright 2006-2026, The MITRE Corporation. CWE is a trademark of The MITRE Corporation. Terms of use: https://cwe.mitre.org/about/termsofuse.html. Their licence, which every copy must carry, reads (as in `licenses/CWE-TERMS.txt`):

> CWE is free to use by any organization or individual for any research, development, and/or commercial purposes, per these CWE Terms of Use. Accordingly, The MITRE Corporation hereby grants you a non-exclusive, royalty-free license to use CWE for research, development, and commercial purposes. Any copy you make for such purposes is authorized on the condition that you reproduce MITRE's copyright designation and this license in any such copy. CWE is a trademark of The MITRE Corporation.

**OWASP Web Security Testing Guide.** Copyright OWASP Foundation, licensed under the Creative Commons Attribution-ShareAlike 4.0 International license (CC BY-SA 4.0), https://creativecommons.org/licenses/by-sa/4.0/, full text in `licenses/WSTG-LICENSE.txt`. `wstg.json` is an adaptation of it (descriptions shortened, as said above), so the file and anything made from it stays under CC BY-SA 4.0 and credits OWASP. Where OmniWarrant shows a description from it (the pentest tester's and the Assistant's `knowledge_lookup`), the answer names that license.

Code written for OmniWarrant that follows ARTEX (AGPL-3.0, the license of this project as well):

| Files here | Taken from | What was taken |
|---|---|---|
| `src/harnesses/pentest/engine/scripts/build_knowledge.py` | ARTEX `scripts/knowledge/build.py` | The two sources, the fields of each entry and the way descriptions are cut. Rewritten: the ATT&CK part and the license downloads are gone, and a mode that reads the sources from a folder instead of the network is added. A maintainer runs it by hand; OmniWarrant never does. |
| `src/harnesses/pentest/engine/src/ph4/knowledge.py`, `src/core/knowledge.ts` | ARTEX `knowledge/knowledge.go` and `agent/knowledge_tool.go` | The search: an exact id first, then keywords that must all appear, scored by where they match, 5 results by default and 20 at most. Rewritten in Python and TypeScript, with the CWE checks, the common-name aliases and the report fields added. |
| `src/harnesses/pentest/engine/src/ph4/providers.py` | ARTEX `llmpool/health.go` and `llmpool/pool.go` | The circuit breaker of a model endpoint: the cooling-off ladder of one, five and then thirty minutes; the failures that repeat until a person acts (401, 402, 403, 404) opening it at once and the others after three in a row; the statuses that make a request move on to the next endpoint; the codes a provider gives to a refusal of content; and leaving out an endpoint whose context window cannot hold a request. Rewritten in Python in this project's own structure, no Go code was copied. Changed on purpose: a refusal of content never moves a request to the next endpoint (ARTEX's pool does) and does not count against an endpoint's health; an endpoint that fails right after its pause is set aside again at once, for longer; and what the breaker knows lives for one run only. |
| `src/harnesses/pentest/engine/src/ph4/traces.py` | ARTEX `agent/tools.go` (`searchAllWorkerTraces`, `getWorkerTrace`) and `agent/tools_insert.go` | The idea: a worker looks, read only, into what the other workers of the same task did, to find a detail that was seen and never written down; a keyword search across the other workers that leaves out the caller's own steps, answers with ids, and a second call that reads chosen steps in full. Rewritten in Python in this project's own structure, no Go code was copied. Changed on purpose: the tools read a copy kept in memory (never a stored record); every word of a search must be in the same step; passwords, tokens, keys and cookies are removed before a step is kept; the answer is a data frame with a random code; and a call is refused after a number of calls or of refusals in a row. |

### The address lists of the egress proxy (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/docker/egress_proxy.py` (`NEVER_OPENED`, `INTERNAL_RANGES`, `address_class`), and `src/shared/pentest-addresses.ts` (`classifyAddress`, the same lists written again in TypeScript so that the consent dialog says what the proxy will say) |
| Taken from | ARTEX, `sandbox/policy.go` (`defaultDeniedPrefixes`) and `sandbox/never.go` (`neverCIDRs`), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The 21 address ranges that ARTEX's sandbox exit does not open by default (private networks, loopback, the shared range 100.64.0.0/10, multicast, reserved, IPv6 documentation, 6to4, Teredo), the addresses that no scope opens there (the link-local range 169.254.0.0/16 and the Azure and Alibaba Cloud metadata addresses, `fd00:ec2::254` and `fd20:ce::254`, `0.0.0.0` and `::`), and the rule that an IPv4-mapped, NAT64 or 6to4 address is judged as the IPv4 address it carries. It is a list of facts about address space, rewritten in Python in this project's own structure; no Go code was copied. Added here: `192.0.0.192`, and the sorting into addresses that are never opened and addresses that only a host the engagement names itself may reach. |

### The parameter and API word lists of the mapping (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/assets/wordlists/params.txt` and `api.txt` |
| Taken from | ARTEX, `wordlists/params.txt` and `wordlists/api.txt`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well. ARTEX's `wordlists/README.md` says they are curated in-house and are not redistributed third-party files. |
| What was taken | The two lists as ARTEX ships them: 949 parameter names and 964 API path segments, every line unchanged and in the same order (`params.txt` is 9,641 bytes and `api.txt` 10,121 bytes, the sizes ARTEX gives). OmniWarrant only wrote the line ends as LF. The other lists ARTEX ships (`common.txt`, `subdomains.txt`) were not taken. |
| How they are used | The harness copies them beside the mapping probe in the sandbox (`ph4/parameters.py`). They complement the SecLists files of the sandbox image, which are listed in `docker/wordlists.json` and keep their own MIT license: the probe asks routes about the names of `params.txt` before the image's `parameter-names.txt`, and adds the segments of `api.txt` after the image's API lists. The code that does the asking (`ph4/assets/recon_probe.py`) was written for OmniWarrant; no code of ARTEX was copied. |

### The release workflow, the Dependabot entries and the changelog extractor (ARTEX)

| | |
|---|---|
| Files here | `.github/workflows/release.yml`, `.github/dependabot.yml`, `scripts/release/changelog.ts` |
| Taken from | ARTEX, `.github/workflows/release.yml`, `.github/dependabot.yml` and `scripts/extract-changelog-section.sh`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The shape of a release started by a tag (a dry run by hand, builds, a component list in the CycloneDX format, a checksum list, a provenance attestation, a release body from the changelog), the weekly Dependabot entries for actions and Docker with their commit prefixes, and the rule that keeps the Python base image on its line. The behavior of the changelog extractor (a heading matched whole, the blank lines around a section dropped, a section of blank lines counted as empty). Rewritten for Bun and for OmniWarrant's own signing, the extractor in TypeScript instead of shell; no file was copied as it was. |

### The image attestations and the anonymous download check (ARTEX)

| | |
|---|---|
| Files here | `.github/workflows/pentest-images.yml`, `scripts/image-publish.ts` |
| Taken from | ARTEX, `.github/workflows/release.yml` (the jobs that publish its sandbox images and its panel image), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| What was taken | Two ideas: attaching a provenance record and a component list (SBOM) to each image that is published, and checking after a push that the image can be downloaded without signing in (an empty Docker configuration, a few attempts, a message that says to make the package public), because a new package of GitHub's registry is private until its owner changes that. Rewritten in TypeScript in this project's own structure: the check reads the digests file and asks for the address an install asks for. No YAML or shell was copied as it was. |

### Encryption of saved secrets at rest (ARTEX)

| | |
|---|---|
| Files here | `src/core/secrets.ts`, `src/core/secrets-files.ts`, `src/cli/secrets.ts` |
| Taken from | ARTEX, `db/secrets.go`, `db/secrets_test.go` and `scripts/rotate-secrets.sh`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The design, not the code: AES-256-GCM with a random nonce for each value and the place it belongs to as authenticated data (`<file>.<field>` here, `<table>.<column>` there), the `enc:v1:` prefix over the base64 of nonce and ciphertext, empty values staying empty, a key taken from a variable (base64 or hex) before a `secret.key` file created owner-only with `O_EXCL`, never making a key over sealed data, checking the key before using it, and a rotation that re-seals everything before the new key takes the old one's place. Rewritten in TypeScript for OmniWarrant's JSON files; no Go or shell code was copied. Added here: the key outside the data folder, the marker with the key's id, the sealing of a pentest's accounts and run traces, a rotation that can be finished after it stopped, and `reset` for a lost key. |

### The wrapper forms of the guard's evasion tests (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/tests/test_guardrails_evasion.py` (`SHELL_WRAPPERS`, and the wrapped commands in the families of `REFUSED`) |
| Taken from | ARTEX, `intercept/argv_failclosed_test.go` and the property about wrapped and dynamic commands in `intercept/property_invariants_test.go`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The list of ways a command can be carried to a shell: wrapper programs (su, runuser, script, unshare, setpriv, nsenter, systemd-run, firejail, catchsegv, pkexec, busybox and the other shells), here-documents and here-strings, a pipe into a shell, process substitution, `source` and `eval`, `$'...'` strings; and the idea that a command whose text cannot be read is not taken for a harmless one (here it is refused when a destructive word stands next to it). It is a list of command-line shapes, rewritten in Python as templates around destructive payloads (the Go file wraps `nmap`), with the allow and refuse answers of this project's own guard; no Go code was copied. |

### The review gates and the defense catalogue (ARTEX, codeaudit)

| | |
|---|---|
| Files here | `src/harnesses/code-scanning/gates.ts` |
| Taken from | ARTEX, `skills/codeaudit/SKILL.md`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| Which adapts | the methodology of VulnHunter (Capital One, Apache-2.0, maintained fork by Neal Bridges) and of bug-bounty-hunting-prompts (MIT); ARTEX credits both in that file |
| What was taken | The ideas and their order: list the defenses that many routes share before judging a candidate; three gates a candidate must pass (reachable, controlled by the attacker, a new capability for the attacker); no rejection without the file and line of the code that stops it; and three review questions (a scoping value replaced by a wildcard, a sanitizer that does not match the context of its sink, and the callers of the callers of a sink). The prompts were written again for OmniWarrant, and some sentences stay close to the original. Added here: the harness checks every citation against the source snapshot and keeps the source text, a verdict that does not meet the gates stays uncertain, and the gates and citations are stored with the finding. Not taken: the input inventory and the executed proof of concept. The sweep and the count cross-check are in the next entry. |

The licenses and notices of VulnHunter and of bug-bounty-hunting-prompts are not held in this repository: add them before publishing.

### The sweep and the count cross-check (ARTEX, codeaudit)

| | |
|---|---|
| Files here | `src/harnesses/code-scanning/sweep.ts`, `src/shared/sweep.ts` |
| Taken from | ARTEX, `skills/codeaudit/SKILL.md` (the section "Sweep and count cross-check"), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| What was taken | The ideas: for each confirmed root cause, search the whole codebase for the same pattern and give every instance its own disposition (a finding of its own, or eliminated with the cited code that stops it); and before the final summary, check that every candidate appears exactly once as confirmed, eliminated or downgraded, so that nothing is dropped silently. The prompts and the code were written again for OmniWarrant; no text was copied. Added here: the harness runs the search itself and counts the places, so a place the model does not answer is downgraded and not dropped; an elimination is kept only when the code it cites is found in the snapshot, is not a comment and is not the matching lines; the places a sweep settles, the new findings it files and the ones a scan takes from its sweeps are bounded; and the count is checked against the list of candidates that the hunters and the sweeps say they filed. Not taken: the sweep table and the other artifacts kept in a work directory. |

### The scope of a negative result (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/observations.py`, `src/shared/observations.ts` |
| Taken from | ARTEX, `agent/fact_scope.go` (`FactObservationScope`), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| What was taken | The idea that a negative result is kept with the conditions it was seen under (host, path, method, identity, status, and what was not tried), so that it is not read as a blanket claim; the names of those fields; the size limits for a host, a path, a method, a phrase and a list of phrases; and the rule that a text is folded to one plain line. Rewritten in Python for OmniWarrant, with its own structure: the notes are written through two tools of the harness, kept as `fact` nodes of the run's graph and outside the findings schema, and each field is a closed choice or cut to size in code. No Go code was copied. |

### The human-check probe (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/human_checks.py` and `src/harnesses/pentest/engine/src/ph4/assets/human_check_probe.js` |
| Taken from | ARTEX, `server/sharedbrowser.go` (`captchaFrameHosts`, `humanCheckProbe` and `humanCheckWording`), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| What was taken | The lists: the CAPTCHA providers recognised by the address of their frame (reCAPTCHA, hCaptcha, Cloudflare Turnstile, Arkose Labs, DataDome, GeeTest), the selectors of the widgets a provider puts into a page, and the wording of verification pages. The code is rewritten in Python and JavaScript for this project's probe, which is a different design (it reports facts from inside the sandbox's own browser scripts and the engine decides); no Go code was copied and nothing else of ARTEX is used. |

### The skill engine (Norma, ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/skills.py`, `src/harnesses/pentest/owner-skills.ts` and the loop and swarm changes that use them |
| Taken from | Norma, `skill/skill.go` and `llm/skillmsg.go`, https://github.com/BaaRai/Norma, v0.4.14, commit `d582d87d153a9d64ce5a810997317730b1f49561`; ARTEX, `agent/deferred.go` (`SkillIndexBlock`, `skillIndexMax`), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | Apache-2.0 (Norma), AGPL-3.0 (ARTEX, the license of this project as well) |
| What was taken | Ideas only, no code: a skill is a folder with a SKILL.md whose front matter has a name, a description and a license; the model loads one by name with a tool; `${SKILL_DIR}` in the text stands for the skill's folder; the arguments the model passes are quoted as one JSON string so that they stay data; the instructions list the skills' names only, sorted, capped at 1,200 characters with a "+N more" tail, and tell the model to load the matching skill before it hunts a class of weakness. Written again in Python and TypeScript, with a reader that never follows a link, in this project's own structure. Not taken: the skill text as a message of its own, its re-injection after a context compaction, the unlocking of other tools, and the rule that the skill wins over the model's own plan (here a skill never outranks the rules of engagement). |

### The Skills screen and its count of calls (ARTEX)

| | |
|---|---|
| Files here | `web/src/pages/SkillsTab.tsx`, `web/src/pages/skills-view.ts`, `src/harnesses/pentest/skill-catalog.ts`, `src/harnesses/pentest/skill-usage.ts` and the skills switch of `src/harnesses/pentest/engine/src/ph4/skills.py` |
| Taken from | ARTEX, `web/src/app/(main)/system/skills/page.tsx` (the overview, the call ranking and the list of skills never called), `db/skill_usage.go` and `server/skill_usage.go` (the ledger of calls), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | Ideas only, no code: a screen that lists the skills with a count of how often each was asked for and when it was last, a list of the names that were asked for and that no skill had, and a ledger that keeps the name, whether a skill had it and where the call happened, and never what the caller wrote in it. Written again for this project: the count is read from the transcripts the runs already keep and held nowhere, there is no database and no ledger of its own, and the switch is a saved setting that takes a skill out of a run's library. Not taken: the editor, the archive upload, the file tree, the creation of skills, the per-agent visibility and the pages for MCP servers and imports. |

### The Anthropic Messages adapter of the engine (Norma)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/anthropic_compat.py` and `src/harnesses/pentest/engine/tests/test_anthropic_compat.py` |
| Taken from | Norma, `llm/anthropic.go`, `llm/anthropic_thinking_replay_test.go`, `llm/anthropic_redacted_thinking_test.go`, `llm/anthropic_usage_echo_test.go` and `llm/anthropic_system_test.go`, https://github.com/BaaRai/Norma, v0.4.14, commit `d582d87d153a9d64ce5a810997317730b1f49561` |
| License of those files | Apache-2.0 |
| What was taken | Ideas and test scenarios only, no code: a thinking block whose text is empty (the reply was made with the thinking hidden) must still go back with its `thinking` key and its signature, before the tool call it led to; a `redacted_thinking` block goes back whole and in its place, and one assembled from a stream (signature set by a late delta, no thinking text) goes back as it arrived; the input side of the usage that both `message_start` and `message_delta` report is counted once (the largest value of each field, never a sum), and a gateway that reports it only in the second is still counted; the system prompt carries the cache breakpoint. The adapter is written in Python for this project's own request shape (the Responses API the harness speaks), with the test scenarios written again against it. Not taken: the provider abstraction, the Go message types and streaming helpers, and the choice to strip thinking when it is turned off. |

### Routes that answer every different request the same way (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/constant_gate.py`, `src/shared/constant-gate.ts` |
| Taken from | ARTEX, `agent/gate_constant.go` and `agent/gate_constant_test.go`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The idea and its numbers: count, for each host and route, how many different inputs got the very same answer (status, length and a hash of the body), warn at 5 and stop at 8, leave timeouts, rate limits (429) and gateway errors out of the count, let an answer that changes start the count again, and note the route on the shared graph so that the other testers see it. Rewritten in Python for OmniWarrant with its own structure: one curl request per command is read (no loop expansion), the stop is a stall like a repeating tester's (`repetition.py`), the thresholds are `LoopConfig` fields that are checked, and nothing is read from a command except the route. No Go code was copied. Not taken: the CTF heuristic that switches a strict mode on, the environment variables, the hand-off to an operator, and the lookup in a traffic store. Added here: only refusals and redirects count (a 2xx never does), a command that measures time or uses an out-of-band channel is never counted, the platform's own proxy refusal is not the target's answer, and a mark is taken off a route that answers differently later. |

### Attack chains as steps with prerequisites (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/chains.py`, `src/shared/chains.ts` |
| Taken from | ARTEX, the planner's instructions on serial exploit chains in `agent/planner.go`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of that file | AGPL-3.0, the license of this project as well |
| What was taken | The idea only, no code and no text: a chain whose steps depend on what the step before them really produced is recorded as one list of steps, and a step is handed out only when what it needs is met. ARTEX keeps that list in memory for its planner. Here a chain is data on the run's graph, recorded through three tools of the harness and journalled in `graph.jsonl`; a step is opened by code, and only when what it rests on is proven by the platform (a finding confirmed by replay or proof of concept, a positive note on a route the platform saw probed); a link to a node that does not exist is refused. |

### Whose a request was, and two exchanges compared (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/identity_diff.py`, `src/shared/exchange-compare.ts` and `src/harnesses/pentest/engine/tests/compare_cases.json` (the cases both run) |
| Taken from | ARTEX, `traffic/identity_diff.go` and `docs/identity-diff.md`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The idea and its limits: compare two recorded exchanges without sending anything, say whether the requests are the same (method, address, headers other than credentials, body), whether the credentials are the same, different or not observed, whether the response bodies are equal once JSON is normalized (white space and key order ignored, a number kept as it was written), and which fields differ, by name and never by value; at most 20 names, a depth of 6, a sample of 16 array elements, names cut at 128 characters; no comparison of a body that is not whole; a 401 said to possibly mean an expired session; and no verdict. Rewritten in Python and TypeScript with this project's own structure: nothing is compared from the stored copy, which is masked and capped, but from keyed digests made from the capture before masking (the key is never stored), the fields come from a tree of digests that the manifest keeps, the credentials are fingerprints, and the two implementations run one hand-written table of cases. Added here: the sessions that logging in as an account returns are learned, an account is told from the credentials the engagement holds, and a comparison across two parts of a resumed run is refused. No Go code was copied. |

### The exploration graph and the finding lineage (ARTEX)

| | |
|---|---|
| Files here | `web/src/pages/pentests/ChainGraph.tsx`, `web/src/pages/pentests/run-chain.ts`, `web/src/pages/pentests/run-chain.css` |
| Taken from | ARTEX, `web/src/components/exploration-graph.tsx` and `web/src/app/(main)/function/findings/detail/lineage.tsx`, https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | Ideas only, no code and no text: a canvas that draws a run's exploration (the assignments, the notes the workers kept, the findings) as cards joined by arrows, with a legend, a minimap, a search and a drawer that opens on the clicked node; the cards laid out in columns from the first node to the last; and a "lineage" view that keeps only what leads to one finding and what came out of it. Written again for OmniWarrant's own graph, with its own node kinds and relations, its own layout (columns by the longest path, a few sweeps to order each column), cards, search and drawer, and the words of its dashboard. Not taken: the folding of old nodes into a digest, and the drawer's copy of a node's raw data (here the drawer shows only fields chosen in code, so an assignment's instructions or a lease never reach the screen). |

### The HAR export of a run (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/har.ts`, `src/shared/har.ts` |
| Taken from | ARTEX, `docs/traffic-har.md` and `traffic/har.go` (`ExportHAR`), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The ideas of the export, not its code: a HAR 1.2 document ordered by time, a value that was not measured written as -1 in place of an invented one (the size of the headers, the split of the time into send, wait and receive), the entry and size limits of one file, and the report of a cut in the `log` object itself (`_truncated`, `_truncatedReason`, `_totalMatched`, the names ARTEX gives them). Rewritten in TypeScript on another source: OmniWarrant builds the file from the `exchanges.jsonl` its own egress proxy writes, not from a database, and no Go code was copied. Not taken: the import, the filters, the response headers that count exchanges (OmniWarrant has its own, `X-OmniWarrant-HAR-*`). Added here: the credential headers replaced by `[redacted]` unless the person asks to keep what the proxy recorded of them, the traffic marker that stays in every request, the notes on a body that was cut or is still compressed, and the masking of every string with the pentest's own secrets. |

### Requests replayed as other identities (ARTEX)

| | |
|---|---|
| Files here | `src/harnesses/pentest/engine/src/ph4/access_matrix.py`, `src/harnesses/pentest/engine/src/ph4/assets/access_sweep.py`, `src/shared/access-matrix.ts`, `src/harnesses/pentest/access-matrix.ts`, `web/src/pages/pentests/RunAccess.tsx` and `src/harnesses/pentest/engine/tests/access_matrix_example.json` (the file both sides read) |
| Taken from | ARTEX, `traffic/replay.go` (a recorded request sent again through the recording proxy with other headers) and the authorization phase of `skills/api-security/SKILL.md` (the two-session replay of BOLA and BFLA tests, and the warning that matching responses alone do not prove a flaw), https://github.com/BaaRai/ARTEX, v0.7.2, commit `1418228fc374b9df6bcb2fa1dded695571bf7ceb` |
| License of those files | AGPL-3.0, the license of this project as well |
| What was taken | The idea only, no code and no text: repeat what one session requested as another session and with no session, through the proxy that records and limits everything, and set the answers side by side, knowing that equal answers prove nothing alone. ARTEX does it when an operator or its agent asks for one replay. Written again for OmniWarrant, which does it for every request its run recorded: the platform picks the requests (a test account's, answered with a success, never an action, a payload or a public page), the replay is a script that runs in the sandbox and sends nothing except through the egress proxy, with the traffic marker, only GET, HEAD and OPTIONS unless the engagement allows destructive tests (then POST, PUT and PATCH with the body the account really sent, and never DELETE), the sessions are headers the tester saved in the sandbox and that the engine never reads, and the rows are rated by how suspicious their answers are and handed to the independent validator, which decides. No Go code was copied. |

### The OmniWarrant mark and the tab icon (the owner's choice)

| | |
|---|---|
| Files here | `web/src/brand-mark.ts`, `web/src/components/OmniWarrantMark.tsx`, `web/public/favicon.svg`, and the welcome animation in `web/src/components/onboarding.css` |
| Taken from | An image the owner made with ChatGPT's image generator on 2026-12-26 and chose for the project: an eye in a crest ending in a "W". It was traced into outlines here. No other project's code or files were used. It has not been checked against existing trademarks. |
| License | AGPL-3.0-only, like the rest of this repository. |
| What it replaces | The mark that came with OpenHack v2.1.1 (its two drawings and the gold variant it used for the Assistant) is gone from the dashboard, and a test fails if its outline data, its names or its gold comes back. The page of OpenHack's hosted offer (`ProPage`, its style and `web/public/pro/`) was removed earlier, and a test fails if it comes back. |

## Trademarks

"OpenHack" is the name of a product of OpenHack, Inc. OmniWarrant is an independent project: it is not affiliated with, endorsed by or sponsored by OpenHack, Inc. All other product names and marks belong to their owners.

### The reasoning efforts of OpenAI-compatible services (OpenCode)

`src/shared/efforts.ts` adapts, for the Chat Completions services OmniWarrant offers, the `variants` rules of
`packages/opencode/src/provider/transform.ts` from OpenCode (https://github.com/anomalyco/opencode), release v1.18.0,
MIT License, Copyright (c) 2025 opencode. The rules were rewritten and narrowed to the values models.dev also lists.
The rules for the other preset providers were written from each provider's own API documentation, read on 2026-12-26
(Groq, Mistral, xAI, Cerebras, Moonshot, SiliconFlow, Z.AI and Zhipu, MiniMax, Google Gemini, Cohere, Hugging Face,
DeepInfra, Nebius, NVIDIA, DigitalOcean, Alibaba Cloud Model Studio, Volcengine Ark, StepFun, Upstage, Sarvam,
CoreWeave, Baseten, Friendli, Ollama, Requesty, Vercel AI Gateway, NanoGPT, LLM Gateway, ZenMux and Poe), with OpenCode's
`transform.ts` and the models.dev list (https://models.dev, MIT License, Copyright (c) 2025 models.dev) as cross-checks.
Where a document and a cross-check disagreed, the document was followed.

