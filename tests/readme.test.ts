import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LocalWorkspace } from "../src/core/workspace";
import { helpFor, parseCli, validateCli } from "../src/cli/args";
import { settingsPatchSchema } from "../src/shared/contracts";
import { providerDefinitions } from "../src/shared/providers";

/**
 * The README is the first thing a person reads, and it is the one document that is shipped in every release archive. It must
 * describe this project and not the one it came from, promise nothing that cannot be checked, and stay true: the commands it
 * shows must be accepted by the real command line, the providers it lists must be the ones the code has, the files and the
 * environment variables it names must exist. (tests/docs.test.ts also checks its links and the paths it cites.)
 */

const ROOT = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n?/g, "\n");
const readme = () => read("README.md");

/* ── Reading the README ── */

/** The text under a heading, up to the next heading of the same level or a higher one. */
function section(text: string, heading: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex(line => /^#{1,6} /.test(line) && line.replace(/^#+ /, "") === heading);
  if (start < 0) return "";
  const level = lines[start]!.match(/^#+/)![0].length;
  const end = lines.findIndex((line, index) => index > start && /^#{1,6} /.test(line) && line.match(/^#+/)![0].length <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

const headings = (text: string) => text.split("\n").filter(line => /^#{1,6} /.test(line)).map(line => line.replace(/^#+ /, ""));

/** The fenced blocks of a document: their language and their text. */
function fences(text: string): { language: string; body: string }[] {
  return [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map(match => ({ language: match[1]!, body: match[2]! }));
}
const withoutFences = (text: string) => text.replace(/^```[\s\S]*?^```$/gm, "");

/* ── Checking the commands it shows ── */

/** A command line cut into words the way a shell does it, without its comment and its redirection. */
function words(line: string): string[] {
  const found: string[] = [];
  let current = "", quote = "", started = false;
  for (const character of line) {
    if (quote) { if (character === quote) quote = ""; else current += character; continue; }
    if (character === "'" || character === '"') { quote = character; started = true; continue; }
    if (/\s/.test(character)) { if (started || current) { found.push(current); current = ""; started = false; } continue; }
    if (character === "#" && !current && !started) break;
    current += character;
  }
  if (started || current) found.push(current);
  const redirect = found.indexOf(">");
  return redirect < 0 ? found : found.slice(0, redirect);
}

/**
 * What is wrong with one `omniwarrant ...` command, as the command line itself would say: an unknown command or flag, a flag the command
 * does not take, a wrong number of arguments. `complete` is false for a command quoted in a sentence, which may leave its arguments out.
 */
function commandProblem(line: string, complete: boolean): string | undefined {
  try {
    const { values, positionals } = parseCli(words(line).slice(1));
    // The same order as runCli: help and --version are answered before the command is checked.
    if (positionals[0] === "help") { helpFor(positionals[1]); return undefined; }
    if (values.help) { helpFor(positionals[0]); return undefined; }
    if (values.version) return undefined;
    if (complete) validateCli(positionals, values);
    else if (positionals[0] !== undefined) helpFor(positionals[0]);
    return undefined;
  } catch (error) {
    return `${line}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Every problem with the `omniwarrant` commands of a document: whole lines of its shell blocks, and the commands quoted in its sentences. */
function commandProblems(text: string): { checked: number; problems: string[] } {
  const lines = fences(text).filter(block => block.language === "sh").flatMap(block => block.body.split("\n"))
    .map(line => line.trim()).filter(line => line === "omniwarrant" || line.startsWith("omniwarrant "));
  const quoted = [...withoutFences(text).matchAll(/`(omniwarrant(?: [^`\n]*)?)`/g)].map(match => match[1]!);
  const problems = [
    ...lines.map(line => commandProblem(line, true)),
    ...quoted.map(line => commandProblem(line, false)),
  ].filter((problem): problem is string => problem !== undefined);
  return { checked: lines.length + quoted.length, problems };
}

/* ── Looking in the code ── */

let codeText: string | undefined;
/** The text of everything the program is made of, to look a name up in. */
function code(): string {
  if (codeText === undefined) {
    const parts: string[] = [];
    for (const pattern of ["src/**/*.{ts,tsx,py,json}", "web/src/**/*.{ts,tsx}", "scripts/**/*", "bin/*", "install.sh", "install.ps1", "vite.config.ts", ".github/workflows/*.yml"]) {
      for (const file of new Bun.Glob(pattern).scanSync({ cwd: ROOT, onlyFiles: true })) {
        try { parts.push(readFileSync(join(ROOT, file), "utf8")); } catch { /* a file that cannot be read as text holds no name */ }
      }
    }
    codeText = parts.join("\n");
  }
  return codeText;
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

/* ── Tests ── */

describe("the README describes OmniWarrant", () => {
  test("is titled OmniWarrant and has the sections a newcomer looks for", () => {
    const text = readme();
    expect(text.startsWith("# OmniWarrant\n")).toBe(true);
    const present = headings(text);
    const required = [
      "Where it comes from", "What it does", "Install", "Start your first scan", "Providers", "Dashboard", "Pentests", "Pentest safeguards",
      "Docker Desktop and WSL 2 on Windows", "Terminal commands", "Data and source handling", "Privacy", "Updating", "Documentation", "Development", "License",
    ];
    expect(required.filter(heading => !present.includes(heading))).toEqual([]);
  });

  test("says where it comes from, links the notice and the history, and gives the license", () => {
    const origin = section(readme(), "Where it comes from");
    expect(origin).toContain("OpenHack v2.1.1");
    expect(origin).toContain("[NOTICE.md](NOTICE.md)");
    expect(origin).toContain("[ORIGINE.md](ORIGINE.md)");
    const license = section(readme(), "License");
    expect(license).toContain("AGPL-3.0-only");
    expect(license).toContain("[LICENSE](LICENSE)");
    expect(JSON.parse(read("package.json")).license).toBe("AGPL-3.0-only");
    expect(read("LICENSE")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  });

  test("keeps the copyright line of the work it is derived from, as NOTICE.md gives it", () => {
    const line = read("NOTICE.md").match(/Copyright \(c\) \d{4} OpenHack/)?.[0];
    expect(line).toBeDefined();
    expect(section(readme(), "License")).toContain(line!);
  });

  test("promises nothing it cannot keep: no hosted offer, no paid plan, no address of the project it came from, no measured result", () => {
    const forbidden: [string, RegExp][] = [
      ["a paid plan", /\bPro (plan|tier|subscription|offer)\b|OpenHack Pro|\bper month\b|\bfree trial\b|\bSaaS\b/i],
      ["an address or a name of the services it came from", /open[h]ack\.com|open[h]ackai|install\.open[h]ack|OPEN[H]ACK_|X-Open[H]ack|\.open[h]ack\b/i],
      ["a measured result or a superlative", /\bbenchmarks?\b|\bstate[- ]of[- ]the[- ]art\b|\bbest[- ]in[- ]class\b|\bindustry[- ]leading\b|\bfinds? (all|every)\b|\b\d+(\.\d+)?\s?%/i],
    ];
    // The name of a linked document is not a claim: docs/BENCHMARKS.md says how to measure, and the README still states no result.
    const prose = readme().replace(/\[docs\/([A-Z-]+\.md)\]\(docs\/\1\)/g, "");
    expect(forbidden.filter(([, pattern]) => pattern.test(prose)).map(([what]) => what)).toEqual([]);
  });

  test("links every document of the project, so that none is lost", () => {
    // tests/docs.test.ts checks that each link resolves, images included; this checks that each document is linked.
    const text = readme();
    const docs = readdirSync(join(ROOT, "docs")).filter(name => name.endsWith(".md")).map(name => `docs/${name}`);
    const topLevel = ["SECURITY.md", "CONTRIBUTING.md", "CODE_OF_CONDUCT.md", "CHANGELOG.md", "AGENTS.md", "DECISIONS.md", "NOTICE.md", "ORIGINE.md", "THIRD_PARTY_NOTICES.md", "LICENSE"];
    expect(docs.length).toBeGreaterThan(0);
    expect([...docs, ...topLevel].filter(path => !text.includes(`](${path})`))).toEqual([]);
  });

  test("tests/docs.test.ts checks the README: its links, its images, the paths it cites and the words it must not hold", () => {
    expect(read("tests/docs.test.ts")).toMatch(/const ROOT_DOCS = \[[^\]]*"README\.md"/);
  });
});

describe("the README states the pentest safeguards", () => {
  /** The safeguards AGENTS.md lists, in its words: `- **Name.** ...` under "Pentest safeguards". */
  function agentsSafeguards(): string[] {
    const block = read("AGENTS.md").split(/^## /m).find(part => part.startsWith("Pentest safeguards")) ?? "";
    return [...block.matchAll(/^- \*\*(.+?)\.\*\*/gm)].map(match => match[1]!);
  }

  test("names each safeguard that AGENTS.md lists, and says that none can be turned off", () => {
    const names = agentsSafeguards();
    expect(names.length).toBeGreaterThanOrEqual(7);
    const stated = section(readme(), "Pentest safeguards");
    expect(names.filter(name => !stated.includes(`**${name}.**`))).toEqual([]);
    expect(stated).toContain("None of them can be turned off");
    expect(stated).toContain("docs/PENTEST-SAFEGUARDS.md");
  });

  test("writes the traffic marker header as the engine does", () => {
    const header = read("src/harnesses/pentest/engine/src/ph4/marker.py").match(/^HEADER = "([^"]+)"/m)?.[1];
    expect(header).toBe("X-OmniWarrant-Engagement");
    expect(section(readme(), "Pentest safeguards")).toContain(`\`${header}: <the pentest's ID>\``);
  });

  test("says that the command line cannot start a pentest, as the command line cannot", () => {
    expect(commandProblem("omniwarrant pentest start PENTEST_ID", true)).toContain("does not start, resume or create a pentest");
    expect(readme()).toContain("has no word that starts one");
  });
});

describe("the README stays true to the code", () => {
  test("every omniwarrant command it shows is accepted by the command line", () => {
    const { checked, problems } = commandProblems(readme());
    expect(checked).toBeGreaterThan(40);
    expect(problems).toEqual([]);
  });

  test("the command check catches an unknown command, an unknown flag, a flag in the wrong place, a missing argument and a pentest start", () => {
    const text = [
      "```sh",
      "omniwarrant frobnicate",
      "omniwarrant scan --no-such-flag",
      "omniwarrant show",
      "omniwarrant pentest start PENTEST_ID",
      "omniwarrant dashboard stop --no-open",
      "omniwarrant scan . --sarif results.sarif   # a good one",
      "```",
      "Run `omniwarrant nothing-like-it` or `omniwarrant secrets enable`.",
    ].join("\n");
    const { checked, problems } = commandProblems(text);
    expect(checked).toBe(8);
    expect(problems).toHaveLength(6);
    expect(problems.join("\n")).toContain("frobnicate");
    expect(problems.join("\n")).toContain("no-such-flag");
    expect(problems.join("\n")).toContain("Usage: omniwarrant show");
    expect(problems.join("\n")).toContain("does not start, resume or create a pentest");
    expect(problems.join("\n")).toContain("--no-open applies to starting the dashboard");
    expect(problems.join("\n")).toContain("nothing-like-it");
  });

  test("the command words handle quotes, a comment and a redirection", () => {
    expect(words("omniwarrant note A:B 'Reviewed the boundary; ok.'   # a comment")).toEqual(["omniwarrant", "note", "A:B", "Reviewed the boundary; ok."]);
    expect(words("omniwarrant findings --format sarif > results.sarif")).toEqual(["omniwarrant", "findings", "--format", "sarif"]);
    expect(words('omniwarrant scan --context ""')).toEqual(["omniwarrant", "scan", "--context", ""]);
  });

  test("every setting it asks you to change is a setting", () => {
    const keys = Object.keys(settingsPatchSchema.shape);
    const named = [...readme().matchAll(/omniwarrant config set (\w+)/g)].map(match => match[1]!);
    expect(named.length).toBeGreaterThanOrEqual(5);
    expect(named.filter(key => !keys.includes(key))).toEqual([]);
  });

  test("its provider table lists the providers the code has, and which of them can run a pentest", () => {
    const rows = section(readme(), "Providers").split("\n").filter(line => line.startsWith("| ")).slice(2)
      .map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));
    const expected = [
      ...Object.values(providerDefinitions).map(definition => [definition.label, definition.pentests ? "Yes" : "No"]),
      ["Custom endpoint", "Yes"],
    ];
    expect(rows.every(row => row.length === 4 && row.every(cell => cell.length > 0))).toBe(true);
    expect(rows.map(row => [row[0], row[3]]).sort()).toEqual(expected.sort());
  });

  test("the environment variables it names exist in the code", () => {
    const named = new Set([...readme().matchAll(/\b(?:OMNIWARRANT_[A-Z0-9_]+|(?:OPENAI|ANTHROPIC|MORPH)_API_KEY)\b/g)].map(match => match[0]));
    expect(named.size).toBeGreaterThanOrEqual(8);
    expect([...named].filter(name => !code().includes(name))).toEqual([]);
  });

  test("the files and folders its data tree shows are the ones the code uses", () => {
    const tree = fences(readme()).find(block => block.language === "text" && block.body.includes("outbound.jsonl"));
    expect(tree).toBeDefined();
    const names = tree!.body.split("\n").map(line => line.trim().split(/\s+/)[0] ?? "")
      .flatMap(token => token.split(/<[^>]*>/).flatMap(part => part.split("/"))).filter(name => name.length > 2 && name !== ".json");
    expect(names.length).toBeGreaterThanOrEqual(15);
    expect(names.filter(name => !code().includes(name))).toEqual([]);
    expect(read("src/core/outbound.ts")).toContain("outbound.jsonl");
  });

  test("the addresses it gives are the ones the dashboard and the development server use", async () => {
    const home = await mkdtemp(join(tmpdir(), "omniwarrant-readme-"));
    roots.push(home);
    const port = (await new LocalWorkspace({ home }).getConfiguration()).port;
    const text = readme();
    expect(text).toContain(`http://127.0.0.1:${port}`);
    expect(text).toContain(`its API defaults to port ${port}`);
    expect(read("scripts/dev.ts")).toContain("5173");
    expect(text).toContain("http://localhost:5173");
  });

  test("the development commands it lists are scripts of the project", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    const named = [...readme().matchAll(/\bbun run ([a-z:-]+)/g)].map(match => match[1]!);
    expect(named.length).toBeGreaterThanOrEqual(10);
    expect(named.filter(name => scripts[name] === undefined)).toEqual([]);
  });
});

describe("the privacy section", () => {
  test("says there is no telemetry, no account and no automatic update check, and what does leave", () => {
    const text = section(readme(), "Privacy");
    expect(text).toContain("no telemetry");
    expect(text).toContain("no account");
    expect(text).toContain("no automatic update check");
    expect(text).toContain("requests to the AI provider you chose");
    expect(text).toContain("targets in its scope");
    expect(text).toContain("src/shared/identity.ts");
  });

  test("agrees with the code: updates are off until asked for, and a copy with no repository asks nobody", () => {
    // The two statements the README makes about updates are the ones the settings and the identity module make.
    expect(helpFor("config")).toContain("updateCheck takes on or off and is off until you turn it on");
    expect(helpFor("update")).toContain("A copy with no release repository or signing key never looks for updates");
    expect(section(readme(), "Updating")).toContain("never looks for updates on its own unless you turn that on");
  });
});

describe("THIRD_PARTY_NOTICES.md", () => {
  /** The table of packages: name and license, as written. */
  function listed(): Map<string, string> {
    return new Map([...read("THIRD_PARTY_NOTICES.md").matchAll(/^\| `([^`]+)` \| ([^|]+?) \|$/gm)].map(match => [match[1]!, match[2]!]));
  }

  test("lists every package the application depends on, with the license each one declares", () => {
    const dependencies = Object.keys(JSON.parse(read("package.json")).dependencies as Record<string, string>);
    const table = listed();
    expect(dependencies.filter(name => !table.has(name))).toEqual([]);
    expect([...table.keys()].filter(name => !dependencies.includes(name))).toEqual([]);
    for (const name of dependencies) {
      const declared = (JSON.parse(read(`node_modules/${name}/package.json`)) as { license?: string }).license;
      expect(table.get(name), name).toBe(declared);
    }
  });

  test("names the tools the sandbox images fetch, and keeps the notice about the icons", () => {
    const text = read("THIRD_PARTY_NOTICES.md");
    for (const tool of ["sqlmap", "jwt_tool", "ffuf", "Playwright", "SecLists"]) expect(text, tool).toContain(tool);
    // The Dockerfile is where these tools come from.
    const dockerfile = read("src/harnesses/pentest/engine/docker/agent.Dockerfile");
    for (const tool of ["sqlmap", "jwt_tool", "ffuf", "playwright", "SecLists"]) expect(dockerfile.toLowerCase(), tool).toContain(tool.toLowerCase());
    expect(text).toContain("Lucide");
  });

  describe("what it says about the pinning of the sandbox images", () => {
    const dockerfile = () => read("src/harnesses/pentest/engine/docker/agent.Dockerfile");
    /** The paragraph about the sandbox images, cut into sentences. */
    function sentences(): string[] {
      const paragraph = read("THIRD_PARTY_NOTICES.md").split("\n\n").find(part => part.startsWith("The pentest sandbox images"));
      expect(paragraph).toBeDefined();
      return paragraph!.split(/(?<=\.) (?=[A-Z`\[])/);
    }
    /** The packages the agent image installs with pip on its own line, with whether each one is held to a version range. */
    function pipPackages(): { name: string; range: boolean }[] {
      const line = dockerfile().match(/pip install --no-cache-dir ((?:[\w.-]+==[\w.*]+ ?)+)/)?.[1];
      expect(line).toBeDefined();
      return line!.trim().split(/\s+/).map(spec => {
        const [name, version] = spec.split("==");
        return { name: name!, range: version!.includes("*") };
      });
    }
    /** The name a notice gives to a package: Playwright is written with a capital, the others as they are installed. */
    const written = (name: string) => (name === "playwright" ? "Playwright" : name);

    test("the Dockerfile still holds the ranges the notice has to admit to", () => {
      // If these become exact versions, the notice may say they are pinned; until then it must not.
      expect(pipPackages().filter(entry => entry.range).map(entry => entry.name)).toEqual(["requests", "pyjwt", "playwright"]);
      expect(dockerfile()).toContain("playwright install");
    });

    test("does not call a package pinned when the Dockerfile installs it from a version range", () => {
      const ranged = pipPackages().filter(entry => entry.range).map(entry => written(entry.name));
      // Chromium comes with Playwright, at whatever build that version of Playwright downloads.
      const names = [...ranged, ...(ranged.includes("Playwright") ? ["Chromium"] : [])];
      const all = sentences();
      const admits = all.filter(sentence => /version range/i.test(sentence));
      expect(admits.length).toBeGreaterThan(0);
      for (const name of names) expect(admits.some(sentence => sentence.includes(name)), `${name} is said to be installed from a version range`).toBe(true);
      // A sentence that claims a pin may name only what is pinned.
      const claims = all.filter(sentence => /pinned|checksum|digest/i.test(sentence) && !/version range|not pinned/i.test(sentence));
      expect(claims.length).toBeGreaterThan(0);
      for (const sentence of claims) for (const name of names) expect(sentence, `a pin is claimed for ${name}`).not.toContain(name);
    });

    test("claims a pin only for what the Dockerfiles and the wordlist manifest pin", () => {
      const claimed = sentences().filter(sentence => /pinned|checksum|digest/i.test(sentence) && !/version range|not pinned/i.test(sentence)).join(" ");
      const docker = dockerfile();
      expect(claimed).toContain("digest");
      expect(docker).toMatch(/^FROM \S+@sha256:[0-9a-f]{64}$/m);
      expect(claimed).toMatch(/sqlmap/);
      expect(docker).toMatch(/ARG SQLMAP_COMMIT=[0-9a-f]{40}/);
      expect(claimed).toMatch(/jwt_tool/);
      expect(docker).toMatch(/ARG JWT_TOOL_COMMIT=[0-9a-f]{40}/);
      expect(claimed).toMatch(/ffuf/);
      expect(docker).toMatch(/ARG FFUF_SHA256_AMD64=[0-9a-f]{64}/);
      expect(claimed).toMatch(/SecLists|wordlist/);
      expect(JSON.parse(read("src/harnesses/pentest/engine/docker/wordlists.json")).commit).toMatch(/^[0-9a-f]{40}$/);
    });

    test("points to the place that says what is and is not pinned", () => {
      expect(read("THIRD_PARTY_NOTICES.md")).toContain("docs/SANDBOX.md");
      expect(read("docs/SANDBOX.md")).toContain("Not covered: the Debian and Python packages the agent image installs, and the browser Playwright downloads");
    });
  });
});
