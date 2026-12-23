import { describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { LocalWorkspace } from "../../src/core/workspace";
import { startDashboard } from "../../src/server";
import { securityHeaders } from "../../src/server/security";
import { DARK_QUERY, THEME_STORAGE_KEY, resolveTheme, savedThemeChoice } from "../../web/src/theme";

const web = join(import.meta.dir, "../../web");
const script = readFileSync(join(web, "public/theme-boot.js"), "utf8");
const page = readFileSync(join(web, "index.html"), "utf8");

/** A browser, as far as the boot script can tell. */
type Browser = {
  /** What localStorage holds under the theme's key; "denied" when the browser refuses any use of storage. */
  saved: string | null | "denied";
  /** Whether the operating system is set to dark. */
  systemDark?: boolean;
  /** A browser that has no matchMedia. */
  noMediaQuery?: boolean;
};

/** Runs the boot script against a page that starts as index.html ships (data-theme="dark"), and says what it did. */
function boot(browser: Browser) {
  const attributes = new Map([["data-theme", "dark"]]);
  const reads: string[] = [];
  const writes: string[] = [];
  const queries: string[] = [];
  const sandbox: Record<string, unknown> = {
    document: { documentElement: { setAttribute: (name: string, value: string) => attributes.set(name, value) } },
    localStorage: {
      getItem: (key: string) => {
        reads.push(key);
        if (browser.saved === "denied") throw new Error("Storage is not allowed here.");
        return key === THEME_STORAGE_KEY ? browser.saved : null;
      },
      setItem: (key: string) => writes.push(key),
      removeItem: (key: string) => writes.push(key),
      clear: () => writes.push("*"),
    },
  };
  if (!browser.noMediaQuery) {
    sandbox.matchMedia = (query: string) => {
      queries.push(query);
      return { matches: browser.systemDark === true && query === DARK_QUERY };
    };
  }
  runInNewContext(script, sandbox);
  return { theme: attributes.get("data-theme"), reads, writes, queries };
}

describe("the boot script", () => {
  test("puts the saved theme on the page before anything is drawn", () => {
    expect(boot({ saved: "light" }).theme).toBe("light");
    expect(boot({ saved: "dark" }).theme).toBe("dark");
    expect(boot({ saved: "system", systemDark: false }).theme).toBe("light");
    expect(boot({ saved: "system", systemDark: true }).theme).toBe("dark");
    // A first run, and a value this version does not know.
    expect(boot({ saved: null }).theme).toBe("dark");
    expect(boot({ saved: "sepia" }).theme).toBe("dark");
    expect(boot({ saved: "" }).theme).toBe("dark");
  });

  test("lands on the theme the app itself would settle on, for every saved value and either system setting", () => {
    for (const saved of [null, "", "dark", "light", "system", "Light", "SYSTEM", " light", "auto", "0", "{}"]) {
      for (const systemDark of [false, true]) {
        expect(boot({ saved, systemDark }).theme, `saved ${JSON.stringify(saved)}, system dark ${systemDark}`).toBe(resolveTheme(savedThemeChoice(saved), systemDark));
      }
    }
  });

  test("leaves the page dark, as it ships, when storage or the media query cannot be used", () => {
    expect(boot({ saved: "denied" }).theme).toBe("dark");
    expect(boot({ saved: "system", noMediaQuery: true }).theme).toBe("dark");
    // Without the media query the choice that does not need it still works.
    expect(boot({ saved: "light", noMediaQuery: true }).theme).toBe("light");
    // And the app, which reads the same storage, settles on dark too.
    expect(savedThemeChoice(null)).toBe("dark");
  });

  test("only reads the theme choice, and asks the system's setting only when the choice is to follow it", () => {
    for (const saved of [null, "light", "dark", "system", "other"]) {
      const run = boot({ saved, systemDark: true });
      expect(run.reads).toEqual([THEME_STORAGE_KEY]);
      expect(run.writes).toEqual([]);
      expect(run.queries).toEqual(saved === "system" ? [DARK_QUERY] : []);
    }
  });
});

describe("the page", () => {
  const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map(([, attributes, body]) => ({ attributes: attributes!.trim(), body: body!.trim() }));

  test("loads the boot script first, as a plain script that holds up the first paint", () => {
    // No type="module", async or defer: any of them lets the page be drawn before the theme is set.
    expect(scripts[0]).toEqual({ attributes: 'src="/theme-boot.js"', body: "" });
    const at = page.indexOf('src="/theme-boot.js"');
    expect(at).toBeGreaterThan(page.indexOf("<head>"));
    expect(at).toBeLessThan(page.indexOf("</head>"));
    expect(at).toBeLessThan(page.indexOf('src="/src/main.tsx"'));
  });

  test("has no inline script: the Content-Security-Policy would refuse it", () => {
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    for (const { attributes, body } of scripts) {
      expect(body, attributes).toBe("");
      expect(attributes, "a script file of this origin").toMatch(/\bsrc="\/[^"/][^"]*"/);
    }
    const policy = securityHeaders["Content-Security-Policy"].split(";").map(directive => directive.trim());
    expect(policy).toContain("script-src 'self'");
  });

  test("ships in the theme that a first run gets, for the moment before the script runs or when it cannot", () => {
    const shipped = /<html\b[^>]*\bdata-theme="([^"]*)"/.exec(page)?.[1];
    expect(shipped).toBe(resolveTheme(savedThemeChoice(null), false));
  });
});

describe("the dashboard", () => {
  test("serves the boot script from its own origin as JavaScript, under a policy that allows scripts from there only", async () => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), "omniwarrant-theme-")));
    const webDir = join(folder, "web");
    await mkdir(webDir);
    // What `vite build` makes of web/: the page, and the files of web/public beside it.
    await copyFile(join(web, "index.html"), join(webDir, "index.html"));
    await copyFile(join(web, "public/theme-boot.js"), join(webDir, "theme-boot.js"));
    const workspace = new LocalWorkspace({ home: join(folder, "home") });
    const server = startDashboard({ workspace, webDir, port: 0 });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      for (const route of ["/", "/scans/scan-1"]) {
        // Deep links get the same page, so the script has to be named from the root, not from the page's own folder.
        const html = await (await fetch(`${origin}${route}`)).text();
        expect(/<script src="([^"]+)"><\/script>/.exec(html)?.[1], route).toBe("/theme-boot.js");
      }
      const served = await fetch(`${origin}/theme-boot.js`);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toMatch(/^(text|application)\/javascript/);
      expect(served.headers.get("x-content-type-options")).toBe("nosniff");
      const directives = (served.headers.get("content-security-policy") ?? "").split(";").map(directive => directive.trim());
      expect(directives).toContain("script-src 'self'");
      expect(await served.text()).toBe(script);
    } finally {
      await server.stop(true);
      await workspace.shutdown();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
