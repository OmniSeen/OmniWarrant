# Owner decisions (defaults chosen on 2026-12-20)

The owner asked for all 104 improvements of the comparison plan to be built without answering the eight open questions one by one. Each question got the most conservative answer that is consistent with the project's principle, "authorization first". Change a line here, then change the code that depends on it.

1. **Updates and telemetry.** None. No telemetry, no update check against any third-party server, no OpenHack service of any kind. Releases are signed with an OmniWarrant key that the owner supplies later and that never enters the repository; until then the installer refuses unsigned archives.
2. **Other scanning engines.** Not run inside the sandbox. Output files already produced by nmap, httpx, ffuf and nuclei can be imported as unverified leads. No binary analysis (Ghidra and similar).
3. **Exact HTTP proof.** Phase 1: the real requests of the proof-of-concept and control runs are linked to the finding, hashed. Phase 2: HTTPS capture through a per-run certificate authority inside the sandbox, never leaving the run, with the traffic marker, scope and pacing enforced on intercepted traffic exactly as before. If the proxy self-test fails the run falls back to metadata logging and says so.
4. **Interface.** English by default, French provided (translation helper with a parity test). The Nucleo icons (commercial licence) are replaced by Lucide (ISC). OmniWarrant gets its own mark, name and first-run screens; the "OpenHack Pro" page and its images are removed.
5. **Storage.** Local JSON files with versioned migrations and backup and restore. No database server.
6. **Outputs and steering.** Notifications and webhooks are opt-in and off by default. A run can be paused, cancelled, or given an owner note; autonomous approval requests are refused and logged. No shared browser with human take-over, no MCP client, no custom tools.
7. **Models.** Claude is supported natively for pentests. A fallback provider is opt-in; the consent screen names every provider that will see target data; there is never a fallback after a content refusal.
8. **Assistant.** Starting or resuming a pentest from the Assistant goes through the same consent dialog as the dashboard. Settings changes and scan starts from the Assistant sit behind approval cards.
