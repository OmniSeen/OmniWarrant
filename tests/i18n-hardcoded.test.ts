import { describe, expect, test } from "bun:test";
import { dashboardFiles, EXCEPTIONS, findHardcoded, scanFiles } from "../scripts/i18n-hardcoded";

/**
 * The guard against English written straight into the dashboard: every text a person reads goes through t(), tRich() or msg(), so that
 * it can be translated. When this fails, wrap the sentence and add its French to web/src/i18n/locales/fr.json. An exception is only for
 * what is not words for a person (a name, an example of what to type); it goes in scripts/i18n-hardcoded.ts with its reason.
 */

const where = (found: ReturnType<typeof scanFiles>) => found.map((item) => `${item.file}:${item.line} [${item.kind}] ${JSON.stringify(item.text)}`);

describe("the real dashboard", () => {
  test("has no text written outside t(), tRich() and msg()", () => {
    expect(where(scanFiles(dashboardFiles()))).toEqual([]);
  }, 30_000);

  test("is read whole: its pages, its components and its helpers", () => {
    const files = dashboardFiles();
    expect(files).toContain("web/src/App.tsx");
    expect(files).toContain("web/src/pages/pentests/PentestConsent.tsx");
    expect(files).toContain("web/src/components/SidebarMenu.tsx");
    expect(files.length).toBeGreaterThan(180);
  });

  test("keeps a short list of exceptions, each with a reason and each still needed", () => {
    expect(EXCEPTIONS.length).toBeLessThanOrEqual(12);
    for (const exception of EXCEPTIONS) {
      expect(exception.why.length).toBeGreaterThan(10);
      const without = EXCEPTIONS.filter((other) => other !== exception);
      expect({ exception, found: scanFiles([exception.file], undefined, without).length > 0 }).toEqual({ exception, found: true });
    }
  }, 30_000);
});

describe("what the guard catches", () => {
  const texts = (source: string, file = "web/src/x.tsx") => findHardcoded(file, source).map((item) => item.text);

  test("text between tags", () => {
    expect(texts(`const a = <p>No findings yet</p>;`)).toEqual(["No findings yet"]);
    expect(texts(`const a = <p>\n  Saved\n</p>;`)).toEqual(["Saved"]);
  });

  test("a placeholder, a title, an aria-label and the other words a component takes", () => {
    expect(texts(`const a = <input placeholder="Search findings" title="Search" aria-label="Search the list" />;`)).toEqual(["Search findings", "Search", "Search the list"]);
    expect(texts(`const a = <Stat label="Tool calls" note={busy ? "Running now" : "Finished"} />;`)).toEqual(["Tool calls", "Running now", "Finished"]);
  });

  test("a string an expression can show: a choice, a fallback, a joined or templated one", () => {
    expect(texts("const a = <b>{busy ? \"Saving…\" : \"Save\"}</b>;")).toEqual(["Saving…", "Save"]);
    expect(texts("const a = <b>{name || \"Unnamed\"}</b>;")).toEqual(["Unnamed"]);
    expect(texts("const a = <i aria-label={`Remove ${name}`} />;")).toEqual(["Remove {}"]);
    expect(texts("const a = <b>{count > 0 && \"Some were skipped\"}</b>;")).toEqual(["Some were skipped"]);
  });

  test("words kept in an object, and a message set on a screen", () => {
    expect(texts(`const tabs = [{ value: "a", label: "Overview" }];`, "web/src/x.ts")).toEqual(["Overview"]);
    expect(texts(`setError("Could not save the file.");`, "web/src/x.ts")).toEqual(["Could not save the file."]);
  });

  test("nothing that goes through the translator", () => {
    expect(texts(`const a = <p title={t("Saved")}>{t("No findings yet")} {tRich("Open {link}", { link: <a href="#/x">{t("here")}</a> })}</p>;`)).toEqual([]);
    expect(texts(`const tabs = [{ value: "overview", label: msg("Overview") }]; setError(t("Could not save the file."));`)).toEqual([]);
  });

  test("nothing that is not words: identifiers, class names, commands, names, numbers and symbols", () => {
    expect(texts(`const a = <div className="run panel" data-state="open" id="x" role="tab">github.com/new<code>omniwarrant scan</code><kbd>Enter</kbd> · {count} × <b>GitHub</b></div>;`)).toEqual([]);
    expect(texts(`const row = { state: "queued", key: "a b", kind: "low", href: "#/scans", title: "run.id" };`, "web/src/x.ts")).toEqual([]);
  });

  test("a new sentence added to a real screen", () => {
    const source = `import { t } from "../i18n";\nexport const A = () => <section><h2>{t("Settings")}</h2><p>This was forgotten.</p></section>;`;
    expect(findHardcoded("web/src/components/A.tsx", source)).toEqual([{ file: "web/src/components/A.tsx", line: 2, kind: "text", text: "This was forgotten." }]);
  });
});
