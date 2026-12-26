import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEMO_API_PORT, DEMO_FLAG, demoRequested, demoRequestError, DEMO_REFUSAL } from "../src/shared/demo";

/**
 * The demonstration is a development flag and nothing else: it is off unless `bun scripts/dev.ts --demo` is run, nothing the product ships
 * can start it, and the code that holds its data can neither read the machine nor reach the network.
 */

const root = resolve(import.meta.dir, "..");
const SKIPPED = new Set(["node_modules", "dist", ".git", "engine", "__pycache__"]);
const SOURCE = /\.(?:ts|tsx|js|mjs|cjs)$/;

function sources(directory: string): string[] {
  const found: string[] = [];
  let entries;
  try { entries = readdirSync(join(root, directory), { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) found.push(...sources(path)); }
    else if (entry.isFile() && (SOURCE.test(entry.name) || directory === "bin")) found.push(path);
  }
  return found;
}
const text = (file: string) => readFileSync(join(root, file), "utf8");
/** The code with its comments blanked: a word in a comment is not a call. */
const code = (file: string) => text(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");

/** The code with its string and template literals emptied too: the made-up text of a demonstration names fetch calls and hosts, which are words and not calls. */
const statements = (file: string) => code(file).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');

describe("the flag", () => {
  test("is the command line's `--demo` and nothing else: no environment variable, setting or file turns it on", () => {
    expect(DEMO_FLAG).toBe("--demo");
    expect(demoRequested([])).toBe(false);
    expect(demoRequested(["--port", "6969"])).toBe(false);
    expect(demoRequested(["--demo"])).toBe(true);
    // The function reads its argument only: a variable in the environment is not looked at.
    const before = process.env.OMNIWARRANT_DEMO;
    process.env.OMNIWARRANT_DEMO = "1";
    try { expect(demoRequested([])).toBe(false); }
    finally { if (before === undefined) delete process.env.OMNIWARRANT_DEMO; else process.env.OMNIWARRANT_DEMO = before; }
    expect(code("src/shared/demo.ts")).not.toMatch(/process\.env|localStorage|readFile|settings/);
  });

  test("is passed by the development script alone, from its own command line, and `dev` does not pass it", () => {
    const dev = code("scripts/dev.ts");
    expect(dev).toContain("demoRequested(process.argv");
    expect(dev).not.toMatch(/OMNIWARRANT_DEMO/);
    // Without the flag the script serves the real workspace on the real port, as it always did.
    expect(dev).toContain("new LocalWorkspace()");
    const scripts = (JSON.parse(text("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts.dev).toBe("bun scripts/dev.ts");
    expect(scripts["dev:demo"]).toBe("bun scripts/dev.ts --demo");
    // No other script, the build, the package and the release included, carries it.
    expect(Object.entries(scripts).filter(([, command]) => command.includes(DEMO_FLAG)).map(([name]) => name)).toEqual(["dev:demo"]);
    // The demonstration's API listens elsewhere than the real dashboard's default, so the two can run side by side.
    expect(DEMO_API_PORT).not.toBe(6969);
  });

  test("is not known to anything the product runs: the command line, the core, the harnesses and the installed scripts never name it", () => {
    const offenders = ["src/cli", "src/core", "src/harnesses", "src/providers", "bin", "install.sh", "install.ps1"].flatMap(sources).filter(file => /\bdemo\b|createDemoWorkspace|\/demo\//i.test(code(file)));
    // The engine's own sources are not looked at here (their words are the engine's), and the installers are not code files.
    expect(offenders).toEqual([]);
    for (const file of ["install.sh", "install.ps1"]) expect(text(file), file).not.toMatch(/--demo|createDemoWorkspace/);
    expect(code("src/cli/dashboard.ts")).not.toMatch(/\bdemo\b/);
  });

  test("the data is imported by the development script only, never by the server, the page or the product's own code", () => {
    const importers = [...sources("src"), ...sources("web/src"), ...sources("scripts"), ...sources("bin")]
      .filter(file => !file.startsWith("src/demo/"))
      .filter(file => /from\s+["'][^"']*\/demo\/[^"']*["']/.test(code(file)));
    expect(importers).toEqual(["scripts/dev.ts"]);
  });
});

describe("the code that holds the demonstration's data", () => {
  const files = sources("src/demo");

  test("exists, and can neither read nor write the machine, nor start a process, nor reach the network", () => {
    expect(files.sort()).toEqual(["src/demo/bench.ts", "src/demo/pentests.ts", "src/demo/scans.ts", "src/demo/workspace.ts"]);
    for (const file of files) {
      expect(code(file), file).not.toMatch(/node:(?:fs|child_process|net|http|https|tls|dgram|dns|os|worker_threads)|from "(?:fs|child_process|net|http|https)"/);
      expect(statements(file), file).not.toMatch(/(?<![\w.])fetch\b|Bun\.(?:file|write|spawn|serve|connect|\$)|process\.env|process\.|XMLHttpRequest|WebSocket|EventSource|sendBeacon|eval\(|new Function/);
      expect(statements(file), file).not.toMatch(/LocalWorkspace|LocalPentests|readCredentials|homedir/);
    }
  });

  test("the workspace reads none of the user's data: it imports no storage, no credentials and no engine", () => {
    for (const file of files) {
      const imports = [...code(file).matchAll(/from\s+["']([^"']+)["']/g)].map(match => match[1]!);
      for (const target of imports) {
        expect(target, `${file} imports ${target}`).not.toMatch(/core\/(?:files|workspace|credentials|secrets|outbound|backup|chats|migrations)|harnesses\/pentest\/(?:pentests|runner|docker|images)|providers\/(?:models|anthropic|connection-test)/);
      }
    }
  });
});

describe("the rule for a request", () => {
  test("lets a plain read through and refuses every other method and every file that could leave the screen", () => {
    expect(demoRequestError("GET", "/api/scans")).toBeUndefined();
    expect(demoRequestError("HEAD", "/api/scans")).toBeUndefined();
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) expect(demoRequestError(method, "/api/scans"), method).toBe(DEMO_REFUSAL);
    const run = "/api/pentests/d3ad0000-0000-4000-8000-0000000000a1/runs/d3ad0000-0000-4000-8000-0000000000b1";
    for (const path of ["/api/scans/demo-scan-api/sarif", `${run}/sarif`, `${run}/har`, `${run}/bundle`]) expect(demoRequestError("GET", path), path).toBe(DEMO_REFUSAL);
    // Nothing is looked up on the machine either: the editors installed here are not part of a demonstration.
    expect(demoRequestError("GET", "/api/editors")).toBe(DEMO_REFUSAL);
    // The report is text for the screen and starts by saying so.
    expect(demoRequestError("GET", `${run}/report`)).toBeUndefined();
  });
});
