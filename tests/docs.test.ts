import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { createElement } from "react";
import Markdown from "react-markdown";
import { renderToStaticMarkup } from "react-dom/server";
import remarkGfm from "remark-gfm";
import { releaseNotes, withoutTitle } from "../web/src/project-docs";

/**
 * The project documents (readme, security policy, changelog, contributing guide, pull request template and docs/)
 * must stay true. They name files, tests and functions; this test fails when one of them has moved or gone.
 */

const ROOT = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");

const ROOT_DOCS = ["README.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md", ".github/pull_request_template.md"];
const EXPECTED_DOCS = ["docs/ARCHITECTURE.md", "docs/PENTEST-SAFEGUARDS.md", "docs/SANDBOX.md", "docs/TESTING.md"];
const docsFolder = () => readdirSync(join(ROOT, "docs")).filter(name => name.endsWith(".md")).sort().map(name => `docs/${name}`);
const CHECKED = () => [...ROOT_DOCS, ...docsFolder()];

/* ── Looking up a repository path, exactly (a case-insensitive disk must not hide a wrong case) ── */

const listings = new Map<string, string[]>();
function listing(directory: string): string[] {
  let names = listings.get(directory);
  if (!names) {
    try { names = readdirSync(join(ROOT, directory)); } catch { names = []; }
    listings.set(directory, names);
  }
  return names;
}

/** "file" or "directory" when the path exists with exactly this spelling, otherwise undefined. */
function kindOf(path: string): "file" | "directory" | undefined {
  const parts = path.replace(/\/$/, "").split("/");
  let directory = "";
  for (const part of parts) {
    if (!listing(directory).includes(part)) return undefined;
    directory = directory ? `${directory}/${part}` : part;
  }
  return statSync(join(ROOT, directory)).isDirectory() ? "directory" : "file";
}

function globMatches(pattern: string): boolean {
  for (const _ of new Bun.Glob(pattern).scanSync({ cwd: ROOT, dot: true, onlyFiles: false })) return true;
  return false;
}

/* ── Finding what a document cites ── */

/** `dist/` is what `bun run build` writes (git ignores it): whether it exists must not change what a document may say. */
const isBuildOutput = (token: string) => /^(?:\.\/)?dist(?:\/|$)/.test(token);

const PATH_SHAPE = /^[A-Za-z0-9_.@*-]+(?:\/[A-Za-z0-9_.@*-]+)*\/?$/;
const KNOWN_EXTENSION = /\.(?:ts|tsx|js|mjs|cjs|py|md|json|ya?ml|toml|sh|css|html|txt|lock|plist|Dockerfile)$/;

interface Reference {
  /** The text as written in the document. */
  token: string;
  /** A repository path, relative to the root. */
  path: string;
  /** For `path::name`: what must appear in the file. */
  name?: string;
  link?: boolean;
}

const withoutFences = (text: string) => text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");

/**
 * A code span is a repository path when it looks like one: a file with a known extension, a folder with a
 * trailing slash, or something that starts at an entry of the repository root. `path::name` spans always are.
 * Anything else (a command, a header, a setting, `~/.omniwarrant/...`, `<run folder>/report.json`) is ignored.
 */
function references(markdown: string, from: string): Reference[] {
  const found: Reference[] = [];
  const text = withoutFences(markdown);
  for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) {
    const token = span!;
    const split = token.indexOf("::");
    if (split > 0) {
      const path = token.slice(0, split), name = token.slice(split + 2).trim();
      if (PATH_SHAPE.test(path)) found.push({ token, path, name });
      continue;
    }
    if (!PATH_SHAPE.test(token) || token.startsWith(".omniwarrant") || isBuildOutput(token)) continue;
    const segments = token.replace(/\/$/, "").split("/");
    const last = segments[segments.length - 1]!;
    if (KNOWN_EXTENSION.test(last) || token.endsWith("/") || listing("").includes(segments[0]!)) found.push({ token, path: token.replace(/^\.\//, "") });
  }
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target!) || target!.startsWith("#")) continue;
    const path = posix.normalize(posix.join(posix.dirname(from), target!.split(/[#?]/)[0]!));
    found.push({ token: target!, path, link: true });
  }
  return found;
}

/** What is wrong with the references in a document: a missing file, a missing name, a dead link. */
function referenceProblems(markdown: string, from: string): string[] {
  const problems: string[] = [];
  for (const { token, path, name, link } of references(markdown, from)) {
    if (path.includes("*")) {
      if (!globMatches(path)) problems.push(`${from}: \`${token}\` matches no file`);
      continue;
    }
    const kind = kindOf(path);
    if (!kind) {
      problems.push(`${from}: ${link ? "the link" : "`" + token + "`"} points at ${path}, which does not exist. If it is not a file of the repository (for example a file the program writes), write it with a placeholder such as <run folder>/report.json.`);
    } else if (name !== undefined) {
      if (kind !== "file") problems.push(`${from}: \`${token}\` names a folder, but "::" needs a file`);
      else if (!name) problems.push(`${from}: \`${token}\` has nothing after "::"`);
      else if (!readFileSync(join(ROOT, path), "utf8").includes(name)) problems.push(`${from}: ${path} no longer contains "${name}"`);
    }
  }
  return problems;
}

/* ── The changelog format (Keep a Changelog) ── */

const CATEGORIES = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];

function changelogProblems(text: string): string[] {
  const problems: string[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0] !== "# Changelog") problems.push('the first line must be "# Changelog"');
  const releases: { heading: string; version: number[]; date: string }[] = [];
  let section: string | undefined, category: string | undefined, bullets = 0, seen = new Set<string>();
  const closeCategory = () => {
    if (category && bullets === 0) problems.push(`"### ${category}" under ${section} has no entry`);
    category = undefined; bullets = 0;
  };
  for (const line of lines) {
    const level2 = line.match(/^## (.*)$/);
    if (level2) {
      closeCategory();
      section = level2[1]!; seen = new Set();
      if (releases.length === 0 && section !== "[Unreleased]" && !problems.some(p => p.includes("Unreleased"))) problems.push("the first section must be [Unreleased]");
      const release = section.match(/^\[(\d+)\.(\d+)\.(\d+)\] - (\d{4}-\d{2}-\d{2})$/);
      if (section === "[Unreleased]") {
        if (releases.some(item => item.heading === section)) problems.push("[Unreleased] appears twice");
        releases.push({ heading: section, version: [Infinity, 0, 0], date: "9999-12-31" });
        continue;
      }
      if (!release) { problems.push(`"## ${section}" must be "[Unreleased]" or "[x.y.z] - YYYY-MM-DD"`); continue; }
      const date = release[4]!;
      const [year, month, day] = date.split("-").map(Number) as [number, number, number];
      const real = new Date(Date.UTC(year, month - 1, day));
      if (real.getUTCFullYear() !== year || real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) problems.push(`"## ${section}" is not a real date`);
      releases.push({ heading: section, version: [Number(release[1]), Number(release[2]), Number(release[3])], date });
      continue;
    }
    const level3 = line.match(/^### (.*)$/);
    if (level3) {
      closeCategory();
      category = level3[1]!;
      if (!CATEGORIES.includes(category)) problems.push(`"### ${category}" is not one of ${CATEGORIES.join(", ")}`);
      if (seen.has(category)) problems.push(`"### ${category}" appears twice under ${section}`);
      seen.add(category);
      continue;
    }
    if (category && /^- \S/.test(line)) bullets += 1;
  }
  closeCategory();
  if (!releases.some(release => release.heading === "[Unreleased]")) problems.push("there is no [Unreleased] section");
  const dated = releases.filter(release => release.heading !== "[Unreleased]");
  for (let i = 1; i < dated.length; i++) {
    const [newer, older] = [dated[i - 1]!, dated[i]!];
    const order = newer.version.map((part, index) => part - older.version[index]!).find(difference => difference !== 0) ?? 0;
    if (order <= 0) problems.push(`"## ${older.heading}" must have a lower version than the one above it`);
    if (older.date > newer.date) problems.push(`"## ${older.heading}" is dated after the release above it`);
  }
  return problems;
}

/* ── Secrets ── */

function looksLikeSecret(text: string): boolean {
  return /\bsk-[A-Za-z0-9_-]{20,}/.test(text)
    || /\bgh[pousr]_[A-Za-z0-9]{20,}/.test(text)
    || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)
    || /\bAKIA[0-9A-Z]{16}\b/.test(text)
    || /\bxox[abprs]-[A-Za-z0-9-]{10,}/.test(text);
}

/* ── Tests ── */

describe("the project documents exist", () => {
  test("every document the project promises is there and has content", () => {
    const promised = [...ROOT_DOCS, ...EXPECTED_DOCS];
    expect(promised.filter(path => kindOf(path) !== "file")).toEqual([]);
    expect(promised.filter(path => read(path).trim().length < 200)).toEqual([]);
  });

  test("the contributing guide points at each of the four documents in docs/", () => {
    const guide = read("CONTRIBUTING.md");
    expect(EXPECTED_DOCS.filter(path => !guide.includes(path))).toEqual([]);
  });
});

describe("what the documents cite exists", () => {
  test("every file, folder, `path::name` and link in them resolves", () => {
    const problems = CHECKED().flatMap(path => referenceProblems(read(path), path));
    expect(problems).toEqual([]);
  });

  test("a build output under dist/ is never checked, so a built or a clean checkout gives the same answer", () => {
    expect(referenceProblems("It writes `dist/omniwarrant`, `dist/omniwarrant.exe` and `dist/releases`.", "README.md")).toEqual([]);
    // A folder that merely starts with the letters is a path like any other.
    expect(referenceProblems("See `distance/notes.md`.", "README.md")).toHaveLength(1);
  });

  test("the checker finds repository paths and ignores everything else", () => {
    const text = [
      "See `src/core/files.ts`, `src/server/` and `package.json`, or `LICENSE`.",
      "Run `bun run check` with `OMNIWARRANT_HOME` set. It writes `~/.omniwarrant/pentests/<id>/engagement.json` and `<run folder>/report.json`.",
      "The header `X-OmniWarrant-Engagement: <engagement id>`, the rule `rules.destructive`, the type `application/json`, version `1.0.0`.",
      "A test: `tests/docs.test.ts::the checker finds repository paths and ignores everything else`.",
      "Links: [a](docs/TESTING.md#windows-and-other-platforms), [b](https://example.com/a.md), [c](#top).",
      "```sh",
      "cat missing/inside-a-fence.ts",
      "```",
    ].join("\n");
    expect(references(text, "SECURITY.md").map(reference => reference.token)).toEqual([
      "src/core/files.ts", "src/server/", "package.json", "LICENSE",
      "tests/docs.test.ts::the checker finds repository paths and ignores everything else",
      "docs/TESTING.md#windows-and-other-platforms",
    ]);
    expect(referenceProblems(text, "SECURITY.md")).toEqual([]);
  });

  test("the checker reports a missing file, a missing name, a wrong case and a dead link", () => {
    const problems = referenceProblems([
      "`src/nope/missing.ts`", "`src/core/files.ts::aNameThatIsNotInThatFile`", "`src/Core/files.ts`",
      "`src/nope/`", "`src/core/::anything`", "[dead](NOPE.md)", "`src/**/never-there-*.zzz`",
    ].join("\n"), "docs/X.md");
    expect(problems).toHaveLength(7);
    expect(problems[0]).toContain("src/nope/missing.ts");
    expect(problems[1]).toContain('no longer contains "aNameThatIsNotInThatFile"');
    expect(problems[2]).toContain("src/Core/files.ts");
    expect(problems[3]).toContain("src/nope/");
    expect(problems[4]).toContain("names a folder");
    expect(problems[5]).toContain("matches no file");
    expect(problems[6]).toContain("docs/NOPE.md");
  });

  test("a link is resolved from the folder of the document that holds it", () => {
    expect(referenceProblems("[the policy](../SECURITY.md) and [a sibling](TESTING.md)", "docs/ARCHITECTURE.md")).toEqual([]);
    expect(referenceProblems("[wrong](SECURITY.md)", "docs/ARCHITECTURE.md")).toHaveLength(1);
  });
});

describe("SECURITY.md", () => {
  const policy = () => read("SECURITY.md");

  test("states authorized use, how to report, and what is in and out of scope", () => {
    const headings = policy().split("\n").filter(line => line.startsWith("## "));
    const required = [
      "## Authorized use only", "## Supported versions", "## Reporting a vulnerability", "## What is in scope",
      "## What is out of scope", "## Disclosure", "## Safe harbor",
    ];
    expect(required.filter(heading => !headings.includes(heading))).toEqual([]);
    expect(policy()).toContain("Do not open a public issue");
    expect(policy()).toContain("docs/PENTEST-SAFEGUARDS.md");
  });

  test("does not claim there is no release once the changelog lists one", () => {
    const released = /^## \[\d+\.\d+\.\d+\]/m.test(read("CHANGELOG.md"));
    if (released) expect(policy()).not.toContain("has not published a release yet");
    else expect(policy()).toContain("has not published a release yet");
  });
});

describe("CHANGELOG.md", () => {
  test("follows Keep a Changelog: an [Unreleased] section first, then dated releases, newest first", () => {
    expect(changelogProblems(read("CHANGELOG.md"))).toEqual([]);
  });

  test("explains the Security heading and where a safeguard change goes", () => {
    const text = read("CHANGELOG.md");
    expect(text).toContain("Security is also where every change to a pentest safeguard goes");
    expect(text).toMatch(/^### Security$/m);
  });

  test("the format check accepts a good changelog", () => {
    const good = [
      "# Changelog", "", "## [Unreleased]", "", "### Added", "", "- Something.", "",
      "## [1.1.0] - 2027-02-01", "", "### Security", "", "- A fix.", "", "### Fixed", "", "- A bug.", "",
      "## [1.0.0] - 2027-01-15", "", "### Added", "", "- First.", "",
    ].join("\n");
    expect(changelogProblems(good)).toEqual([]);
  });

  test("the format check catches the mistakes that break release notes", () => {
    const base = (body: string) => `# Changelog\n\n## [Unreleased]\n\n${body}`;
    expect(changelogProblems("# Changelog\n\n## [1.0.0] - 2027-01-15\n\n### Added\n\n- x\n")).toContain("the first section must be [Unreleased]");
    expect(changelogProblems(base("### Improved\n\n- x\n"))).toContain('"### Improved" is not one of Added, Changed, Deprecated, Removed, Fixed, Security');
    expect(changelogProblems(base("### Added\n\n"))).toContain('"### Added" under [Unreleased] has no entry');
    expect(changelogProblems(base("### Added\n\n- x\n\n### Added\n\n- y\n"))).toContain('"### Added" appears twice under [Unreleased]');
    expect(changelogProblems(base("## [1.0.0] - 2027-02-30\n\n### Added\n\n- x\n"))).toContain('"## [1.0.0] - 2027-02-30" is not a real date');
    expect(changelogProblems(base("## 1.0.0\n"))).toContain('"## 1.0.0" must be "[Unreleased]" or "[x.y.z] - YYYY-MM-DD"');
    const ascending = base("## [1.0.0] - 2027-01-01\n\n### Added\n\n- x\n\n## [1.1.0] - 2027-02-01\n\n### Added\n\n- y\n");
    expect(changelogProblems(ascending)).toContain('"## [1.1.0] - 2027-02-01" must have a lower version than the one above it');
    const backdated = base("## [1.1.0] - 2027-01-01\n\n### Added\n\n- x\n\n## [1.0.0] - 2027-02-01\n\n### Added\n\n- y\n");
    expect(changelogProblems(backdated)).toContain('"## [1.0.0] - 2027-02-01" is dated after the release above it');
    expect(changelogProblems("# Changelog\n\n## [1.0.0] - 2027-01-15\n")).toContain("there is no [Unreleased] section");
    expect(changelogProblems("# Changelog\n\n## [Unreleased]\n\n## [Unreleased]\n")).toContain("[Unreleased] appears twice");
  });
});

describe("the pull request template", () => {
  test("asks what changed, why, how it was tested and what behavior changes, and about the safeguards", () => {
    const headings = read(".github/pull_request_template.md").split("\n").filter(line => line.startsWith("## "));
    const required = ["## What", "## Why", "## Tests", "## Behavior change", "## Safeguards and outbound connections"];
    expect(required.filter(heading => !headings.includes(heading))).toEqual([]);
    expect(read(".github/pull_request_template.md")).toContain("docs/PENTEST-SAFEGUARDS.md");
  });
});

describe("docs/PENTEST-SAFEGUARDS.md", () => {
  /** The safeguards AGENTS.md lists, in its words: `- **Name.** ...` under "Pentest safeguards". */
  function agentsSafeguards(): string[] {
    const section = read("AGENTS.md").split(/^## /m).find(part => part.startsWith("Pentest safeguards"));
    return [...(section ?? "").matchAll(/^- \*\*(.+?)\.\*\*/gm)].map(match => match[1]!);
  }
  /** The `### Name` sections under "## The safeguards", each with its text. */
  function documented(): Map<string, string> {
    const text = read("docs/PENTEST-SAFEGUARDS.md");
    const block = text.split(/^## /m).find(part => part.startsWith("The safeguards")) ?? "";
    const sections = new Map<string, string>();
    for (const part of block.split(/^### /m).slice(1)) sections.set(part.split("\n")[0]!.trim(), part);
    return sections;
  }
  const isTestPath = (path: string) => /(^|\/)tests?\//.test(path) || /\.test\.ts$/.test(path) || /(^|\/)test_[^/]+\.py$/.test(path);
  const pairs = (text: string) => references(text, "docs/PENTEST-SAFEGUARDS.md").filter(reference => reference.name !== undefined);
  /** What one safeguard's "Enforced in" and "Tests" lists cite, as `path::name` references. */
  function cited(safeguard: string): { enforcing: Reference[]; covering: Reference[] } {
    const [enforced = "", tests = ""] = (documented().get(safeguard) ?? "").split("**Tests**");
    return { enforcing: pairs(enforced.split("**Enforced in**")[1] ?? ""), covering: pairs(tests) };
  }
  /** Every page of the dashboard that opens the consent dialog (`<PentestConsentDialog`), as a repository path. */
  function pagesOpeningTheConsentDialog(): string[] {
    const found: string[] = [];
    for (const file of new Bun.Glob("web/src/**/*.tsx").scanSync({ cwd: ROOT })) {
      const path = file.replace(/\\/g, "/");
      if (/<PentestConsentDialog\b/.test(read(path))) found.push(path);
    }
    return found.sort();
  }

  test("AGENTS.md lists the safeguards this document is built on", () => {
    expect(agentsSafeguards().length).toBeGreaterThanOrEqual(7);
  });

  test("describes exactly the safeguards that AGENTS.md lists", () => {
    expect([...documented().keys()].sort()).toEqual([...agentsSafeguards()].sort());
  });

  test("names, for each safeguard, the code that enforces it and the tests that cover it", () => {
    const problems: string[] = [];
    for (const [name, text] of documented()) {
      const [enforced = "", tests] = text.split("**Tests**");
      const enforcing = pairs(enforced.split("**Enforced in**")[1] ?? "");
      const covering = pairs(tests ?? "");
      if (!enforcing.some(reference => !isTestPath(reference.path))) problems.push(`${name}: no "Enforced in" reference to a source file`);
      if (!covering.some(reference => isTestPath(reference.path))) problems.push(`${name}: no "Tests" reference to a test`);
      if (enforcing.some(reference => isTestPath(reference.path))) problems.push(`${name}: a test is listed under "Enforced in"`);
    }
    expect(problems).toEqual([]);
  });

  test("lists every page that opens the consent dialog, the Assistant's cards included, and only those", () => {
    const listed = cited("Consent screens").enforcing
      .filter(reference => reference.name === "PentestConsentDialog" && reference.path !== "web/src/pages/pentests/PentestConsent.tsx")
      .map(reference => reference.path).sort();
    const opening = pagesOpeningTheConsentDialog();
    // The Assistant's card is one of the ways to start or resume a run: it must be found, and then it must be documented.
    expect(opening).toContain("web/src/pages/HomePage.tsx");
    expect(listed).toEqual(opening);
  });

  test("names the code that makes the Assistant's cards pass the consent dialog, and the tests that cover it", () => {
    const { enforcing, covering } = cited("Consent screens");
    const missing = (references: Reference[], paths: string[]) => paths.filter(path => !references.some(reference => reference.path === path));
    expect(missing(enforcing, ["src/core/chat-consent.ts", "src/core/chats.ts", "src/core/chat-tools.ts", "web/src/pages/HomePage.tsx"])).toEqual([]);
    expect(missing(covering, ["tests/chat-consent.test.ts", "tests/chat-consent-cards.test.ts"])).toEqual([]);
  });

  test("writes the traffic marker header as the code does", () => {
    const code = read("src/harnesses/pentest/engine/src/ph4/marker.py").match(/^HEADER = "([^"]+)"/m)?.[1];
    expect(code).toBe("X-OmniWarrant-Engagement");
    const misspelled = CHECKED().flatMap(path => [...read(path).matchAll(/\bX-[A-Za-z]+-Engagement\b/g)]
      .filter(([header]) => header !== code).map(([header]) => `${path} writes ${header}`));
    expect(misspelled).toEqual([]);
  });
});

describe("the documents stay specific to OmniWarrant", () => {
  test("carry no text about services this project does not have", () => {
    const foreign = /PostgreSQL|\bHelm\b|Kubernetes|\bARTEX\b|openhack\.com|openhackai/i;
    // PentestBench's data, a benchmark's download and not a service, is the one exception (DECISIONS.md).
    const benchData = /https:\/\/github\.com\/openhackai\/pentestbench(?![\w/-]|\.\w)/g;
    expect(CHECKED().filter(path => foreign.test(read(path).replace(benchData, "")))).toEqual([]);
  });

  test("hold no secret, key or token", () => {
    expect(CHECKED().filter(path => looksLikeSecret(read(path)))).toEqual([]);
  });

  test("the secret check catches the common key shapes and leaves ordinary text alone", () => {
    const fakeKey = "sk-" + "a1B2".repeat(8);
    const fakeToken = "ghp_" + "Z9y8".repeat(6);
    expect(looksLikeSecret(`the key is ${fakeKey}`)).toBe(true);
    expect(looksLikeSecret(`token ${fakeToken}`)).toBe(true);
    expect(looksLikeSecret("-----BEGIN " + "PRIVATE KEY-----")).toBe(true);
    expect(looksLikeSecret("use sk-test-key in tests, or an OPENAI_API_KEY variable")).toBe(false);
  });
});

describe("the documents the dashboard shows", () => {
  const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm] }, text));

  test("the release notes start at the first release heading and drop the maintainers' how-to", () => {
    const notes = releaseNotes(read("CHANGELOG.md"));
    expect(notes.startsWith("## [Unreleased]")).toBe(true);
    expect(notes).not.toContain("How to keep it up to date");
    expect(releaseNotes("# Changelog\r\n\r\nIntro.\r\n\r\n## [Unreleased]\r\n\r\n### Added\r\n\r\n- A.\r\n")).toBe("## [Unreleased]\n\n### Added\n\n- A.");
    expect(releaseNotes("  Only text, no release  ")).toBe("Only text, no release");
    expect(releaseNotes("")).toBe("");
  });

  test("the security policy loses only its top-level title", () => {
    expect(withoutTitle("# Security policy\n\nIntro.\n\n## Scope\n\nText.\n")).toBe("Intro.\n\n## Scope\n\nText.");
    expect(withoutTitle("\n\n# Title\nBody")).toBe("Body");
    expect(withoutTitle("## Not a title\n\nBody")).toBe("## Not a title\n\nBody");
    expect(withoutTitle("")).toBe("");
  });

  test("both documents render with their headings", () => {
    const notes = render(releaseNotes(read("CHANGELOG.md")));
    expect(notes).toContain("<h2>[Unreleased]</h2>");
    expect(notes).toContain("<h3>Security</h3>");
    const policy = render(withoutTitle(read("SECURITY.md")));
    expect(policy).toContain("<h2>Reporting a vulnerability</h2>");
    expect(policy).toContain("Do not open a public issue");
    expect(policy).not.toContain("# Security policy");
  });
});
