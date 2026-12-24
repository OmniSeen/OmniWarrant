# Third-party notices

The application uses Bun, Vite (to build the dashboard) and the packages below. These projects and their dependencies retain their respective licenses; see their package distributions and the lockfile for the exact versions.

| Package | License |
| --- | --- |
| `@base-ui/react` | MIT |
| `@tanstack/react-virtual` | MIT |
| `@xyflow/react` | MIT |
| `highlight.js` | BSD-3-Clause |
| `ignore` | MIT |
| `lowlight` | MIT |
| `lucide-react` | ISC |
| `react` | MIT |
| `react-dom` | MIT |
| `react-markdown` | MIT |
| `remark-gfm` | MIT |
| `zod` | MIT |

These are the packages listed under `dependencies` in `package.json`, with the license each one declares. `tests/readme.test.ts` fails when a dependency is added without a line here, or when a line says a license the installed package does not declare.

Standalone release builds embed the Bun runtime pinned in `.bun-version`. Its upstream license and linked-library notices are recorded in `licenses/BUN-LICENSE.md` and included in release archives. Update this file when updating the pinned runtime. Release archives also include the available license and notice files from installed dependencies, and the Inter font license.

Inter is distributed under the SIL Open Font License 1.1. Its complete license is included in `web/public/fonts/OFL.txt` and in the built dashboard.

The dashboard's icons are from Lucide (`lucide-react`, ISC License, Copyright (c) Lucide Icons and Contributors). They are imported in one place, `web/src/components/icons.tsx`, and no other icon library is used. Some Lucide icons are derived from Feather (MIT License, Copyright (c) 2013-present Cole Bemis); the full license text for both is in the `lucide-react` package (`LICENSE`) and is copied into `DEPENDENCY-LICENSES.txt` of every release archive.

The GitHub mark in `web/src/components/icons.tsx`, shown next to a project that comes from a GitHub repository, is the "mark-github" glyph of GitHub's Octicons (MIT License, Copyright (c) GitHub, Inc.). The mark is a trademark of GitHub, Inc. and identifies GitHub only.

The pentest sandbox images are built on your machine, from sources this repository does not contain and its release archives do not redistribute: the Python base image, Playwright with Chromium, `requests`, `pyjwt`, sqlmap, jwt_tool, ffuf and the discovery wordlists from SecLists (MIT License). Each is fetched pinned to a commit, a digest or a checksum recorded in the Dockerfiles under `src/harnesses/pentest/engine/docker/`, and keeps its own license, which is in its upstream repository or package.

Codex and Claude Code are separately installed applications invoked through their public CLIs. Their executables, credentials, and source code are not included in this repository.

Provider brand marks for OpenRouter, Together AI, Fireworks AI, Groq, DeepSeek, Mistral AI, xAI, and Cerebras in `web/src/components/provider-brand-marks.ts` are taken from `@lobehub/icons-static-svg` 1.107.0 (MIT License, Copyright (c) LobeHub). The marks are trademarks of their respective owners and identify those providers only.

The pentest engine embeds two catalogues, MITRE's Common Weakness Enumeration and the OWASP Web Security Testing Guide, in `src/harnesses/pentest/engine/src/ph4/assets/knowledge/` (the dashboard reads the same files). They are not under this project's license: the CWE data is used under MITRE's CWE Terms of Use (copyright The MITRE Corporation), and the testing guide data is licensed CC BY-SA 4.0 (copyright OWASP Foundation). Both license texts are kept beside the data in `licenses/`, and `NOTICE.md` says where the data came from and what was changed.
