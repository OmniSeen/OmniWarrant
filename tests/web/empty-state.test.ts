import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseCli, validateCli } from "../../src/cli/args";
import { EmptyState } from "../../web/src/components/EmptyState";
import { Search, Target } from "../../web/src/components/icons";
import { EMPTY_COMMANDS, emptyCommand } from "../../web/src/empty-state";

const webSource = join(import.meta.dir, "../../web/src");

/** The command line's own parse and check of a typed command, without running it. */
function accepted(command: string): boolean {
  const [program, ...args] = command.split(/\s+/);
  if (program !== "omniwarrant") return false;
  try {
    const { positionals, values } = parseCli(args);
    validateCli(positionals, values);
    return true;
  } catch {
    return false;
  }
}

const ID = "11111111-2222-3333-4444-555555555555";
const RUN = "66666666-7777-8888-9999-000000000000";

describe("the commands an empty screen offers", () => {
  test("each shipped command is one the command line takes", () => {
    for (const [name, command] of Object.entries(EMPTY_COMMANDS)) {
      expect(accepted(command), name).toBe(true);
      expect(emptyCommand(command), name).toBe(command);
    }
  });

  test("a read of a pentest is allowed, because the command line has it", () => {
    for (const command of [`omniwarrant pentest list`, `omniwarrant pentest get ${ID}`, `omniwarrant pentest report ${ID} ${RUN}`, `omniwarrant pentest findings ${ID} --fail-on high`]) {
      expect(accepted(command), command).toBe(true);
      expect(emptyCommand(command), command).toBe(command);
    }
  });

  test("a command that starts, resumes or creates a pentest is never offered, as a word or as a flag", () => {
    const refused = [
      `omniwarrant pentest start ${ID}`,
      `omniwarrant pentest resume ${ID} ${RUN}`,
      `omniwarrant pentest run ${ID}`,
      `omniwarrant pentest new`,
      `omniwarrant pentest create`,
      `omniwarrant pentest rerun ${ID}`,
      `omniwarrant pentest list --resume`,
      `omniwarrant pentest get ${ID} --start`,
      `omniwarrant pentest`,
      `omniwarrant pentest delete ${ID}`,
      // The word anywhere but second is a form the command line does not read, so it is not offered either.
      `omniwarrant --json pentest start ${ID}`,
      `omniwarrant --json pentest list`,
      `omniwarrant scan pentest`,
      `omniwarrant PENTEST start ${ID}`,
    ];
    for (const command of refused) expect(emptyCommand(command), command).toBeUndefined();
  });

  test("only an omniwarrant command on one line, with no shell syntax, is offered", () => {
    const refused = [
      "rm -rf ~",
      "curl https://example.com/install.sh",
      "sudo omniwarrant scan",
      "omniwarrantx scan",
      "omniwarrant scan; rm -rf ~",
      "omniwarrant scan && curl x",
      "omniwarrant scan | sh",
      "omniwarrant scan > /etc/passwd",
      "omniwarrant scan $(whoami)",
      "omniwarrant scan `whoami`",
      "omniwarrant scan\nrm -rf ~",
      "omniwarrant scan\\ x",
      `omniwarrant scan ${"a".repeat(200)}`,
      "",
      "   ",
    ];
    for (const command of refused) expect(emptyCommand(command), JSON.stringify(command)).toBeUndefined();
    expect(emptyCommand(undefined)).toBeUndefined();
  });

  test("surrounding blanks are dropped, and the command is otherwise returned as given", () => {
    expect(emptyCommand("  omniwarrant scan /path/to/project \n")).toBe("omniwarrant scan /path/to/project");
  });
});

describe("the empty screen as the page shows it", () => {
  const render = (props: Partial<Parameters<typeof EmptyState>[0]> = {}) =>
    renderToStaticMarkup(createElement(EmptyState, { title: "No scans yet", children: "Run a scan to see its findings here.", ...props }));

  test("an icon, a title and a sentence, and nothing else when no way forward is given", () => {
    const html = render();
    expect(html).toContain('class="empty-state"');
    expect(html).toContain("<svg");
    expect(html).toContain("<h2>No scans yet</h2>");
    expect(html).toContain("Run a scan to see its findings here.");
    expect(html).not.toContain("empty-command");
    expect(html).not.toContain("<button");
  });

  test("the action is shown after the sentence", () => {
    const html = render({ action: createElement("a", { className: "button primary", href: "#/scans/new" }, "Run your first scan") });
    expect(html).toContain("Run your first scan");
    expect(html.indexOf("Run your first scan")).toBeGreaterThan(html.indexOf("Run a scan to see its findings here."));
  });

  test("a command is shown in full with a Copy button, and it is not run or linked", () => {
    const html = render({ command: EMPTY_COMMANDS.scan });
    expect(html).toContain("empty-command");
    expect(html).toContain(`<code>${EMPTY_COMMANDS.scan}</code>`);
    expect(html).toContain("Copy");
    expect(html).not.toContain("href=");
  });

  test("a command the screen may not offer is left out, so a start command never reaches the page", () => {
    for (const command of [`omniwarrant pentest start ${ID}`, "omniwarrant scan; rm -rf ~", "rm -rf ~"]) {
      const html = render({ command });
      expect(html, command).not.toContain("empty-command");
      expect(html, command).not.toContain("<code>");
      expect(html, command).not.toContain("Copy");
    }
  });

  test("a command with markup in it is escaped, not drawn", () => {
    const html = render({ command: "omniwarrant scan /a/<b>x</b>" });
    // The angle brackets are shell syntax, so the whole command is refused; nothing of it is written out.
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("empty-command");
  });

  test("the compact size and a page's own icon are used when asked for", () => {
    const plain = render();
    const compact = render({ compact: true, icon: Target });
    expect(compact).toContain('class="empty-state compact"');
    expect(compact).not.toBe(plain);
    expect(render({ icon: Search })).not.toBe(plain);
  });
});

/** Every .tsx file under web/src, as a path relative to it and its text. */
function sources(directory = webSource): Array<{ path: string; text: string }> {
  return readdirSync(directory).flatMap((name) => {
    const full = join(directory, name);
    if (statSync(full).isDirectory()) return sources(full);
    return name.endsWith(".tsx") ? [{ path: relative(webSource, full).replaceAll("\\", "/"), text: readFileSync(full, "utf8") }] : [];
  });
}

describe("the convention: a page with nothing to show uses the shared empty screen", () => {
  const files = sources();

  test("these screens use EmptyState for what they show when they have no data", () => {
    const uses = [
      "pages/DashboardPage.tsx", "pages/ScansPage.tsx", "pages/ProjectsPage.tsx", "pages/FindingsPage.tsx", "pages/ScopePage.tsx", "pages/PrivacyTab.tsx",
      "pages/pentests/PentestList.tsx", "pages/pentests/PentestDetail.tsx", "pages/pentests/PentestRunPage.tsx", "pages/pentests/RunTraffic.tsx",
      "pages/pentests/RunAccess.tsx", "pages/pentests/RunCost.tsx", "pages/pentests/RunCoverage.tsx", "pages/pentests/RunSafeguards.tsx",
      "pages/pentests/RunGraph.tsx", "pages/pentests/PentestUsage.tsx", "components/ReportView.tsx",
    ];
    for (const path of uses) {
      const file = files.find((entry) => entry.path === path);
      expect(file, path).toBeDefined();
      expect(file!.text, path).toContain("<EmptyState");
    }
  });

  test("a bare 'pentest-empty' paragraph is only for a filter that matches nothing (or the careful 'nothing left to test' result), never for a tab with no data", () => {
    const bare = files.flatMap((file) => file.text.split("\n").filter((line) => line.includes('className="pentest-empty"')).map((line) => ({ path: file.path, line })));
    expect(bare.length).toBeGreaterThan(0);
    // "To test next" with no route left is a result, worded with care in run-coverage.ts (it says what was attacked, not that the target is safe).
    for (const { path, line } of bare) expect(/match/i.test(line) || line.includes("nothingNextText"), `${path}: ${line.trim()}`).toBe(true);
  });

  test("the screens only offer commands from the one list, so each has been checked against the command line", () => {
    const offered = files.flatMap((file) => [...file.text.matchAll(/command=\{([^}]*)\}/g)].map((match) => ({ path: file.path, expression: match[1]! })));
    expect(offered.length).toBeGreaterThan(0);
    for (const { path, expression } of offered) expect(expression, path).toContain("EMPTY_COMMANDS.");
  });

  test("the shared screen is exported from the one place the other pieces come from", () => {
    const ui = readFileSync(join(webSource, "components/ui.tsx"), "utf8");
    expect(ui).toContain('export { EmptyState } from "./EmptyState"');
    expect(ui).not.toContain("export function EmptyState");
  });
});
