import { describe, expect, test } from "bun:test";
import { checkParity, extractKeys, OTHER_LANGUAGES, readFrench, readOthers, readSources, sortedDictionary } from "../scripts/i18n-check";

/**
 * The parity check, which `bun run check` runs through `bun run test` (and `bun run i18n` runs alone, for a quick answer): every sentence the interface passes to t() or marks with msg() has a French sentence, and
 * every French sentence is used. These tests run it on the real code, and on small files that hold what it must catch.
 */

describe("the real dashboard", () => {
  test("every sentence in the code has a French sentence, every French sentence is used, and the file is in order", () => {
    expect(checkParity({ sources: readSources(), french: readFrench(), others: readOthers() })).toEqual([]);
  });

  test("Spanish, German and Chinese are checked too: each is empty or complete", () => {
    expect([...OTHER_LANGUAGES]).toEqual(["es", "de", "zh"]);
    expect(Object.keys(readOthers())).toEqual(["es", "de", "zh"]);
  });

  test("the check reads the dashboard's code and the shared code it displays", () => {
    const files = Object.keys(readSources());
    expect(files).toContain("web/src/pages/pentests/PentestConsent.tsx");
    expect(files).toContain("src/shared/pentest-consent.ts");
    expect(files.some((file) => file.startsWith("web/src/i18n/"))).toBe(false);
    expect(files.every((file) => !file.includes("\\"))).toBe(true);
  });
});

describe("finding the sentences in a file", () => {
  const keys = (source: string) => extractKeys("x.tsx", source).keys;

  test("t(), tRich(), msg() and say() with a string are keys, in any kind of quote", () => {
    expect(keys(`t("One"); tRich('Two', {}); msg(\`Three\`); t( "Four" ); say("Five {n}", { n })`)).toEqual(["One", "Two", "Three", "Four", "Five {n}"]);
  });

  test("escapes are read as the language reads them", () => {
    expect(keys(String.raw`t("He said \"hi\"\n"); t('It\'s')`)).toEqual(['He said "hi"\n', "It's"]);
  });

  test("a call on another name, or on a member, is not a key", () => {
    expect(keys(`format("x"); obj.t("y"); const t = 1; split("z"); post("w")`)).toEqual([]);
  });

  test("a variable is allowed: the sentence is marked where it is written", () => {
    expect(extractKeys("x.ts", `const a = msg("Open"); show(t(a));`)).toEqual({ keys: ["Open"], problems: [] });
  });

  test("a sentence in a comment is not a key", () => {
    expect(keys(`// t("line comment")\n/* t("block") */ t("real")`)).toEqual(["real"]);
  });

  test("a /* inside a string is not the start of a comment: what follows is still read", () => {
    expect(keys(`const p = t("/app/*, /api/v2/*, staging only"); const q = t("after");`)).toEqual(["/app/*, /api/v2/*, staging only", "after"]);
  });

  test("a // inside a string is not a comment", () => {
    expect(keys(`const u = t("see https://example.com/x"); t("after");`)).toEqual(["see https://example.com/x", "after"]);
  });

  test("a regular expression with a quote or a backtick in it does not hide what follows", () => {
    expect(keys("const r = part.replace(/`/g, \"x\"); const s = line.replace(/'/g, \"\"); t(\"after\")")).toEqual(["after"]);
  });

  test("an apostrophe in JSX text does not hide the next line", () => {
    expect(keys(`<p>Don't do it</p>\n<b>{t("next")}</b>`)).toEqual(["next"]);
  });

  test("a closing JSX tag after a call is not read as a regular expression", () => {
    expect(keys(`<A title={t("one")} /> <B>{t("two")}</B> <C>{t("three")}</C>`)).toEqual(["one", "two", "three"]);
  });

  test("a call inside the ${} of a template is found, and a template with ${} is no sentence", () => {
    expect(keys("const s = `a ${t(\"inner\")} b`; t(\"after\")")).toEqual(["inner", "after"]);
    expect(extractKeys("x.ts", "t(`Hello ${name}`)").problems).toHaveLength(1);
  });

  test("a sentence built by joining is reported, with its line", () => {
    const found = extractKeys("x.ts", `const a = 1;\nt("Hello " + name);`);
    expect(found.problems).toEqual(["x.ts:2: the sentence in t(...) is built by joining: write it whole, with a {placeholder}"]);
  });
});

describe("what the check reports", () => {
  const source = { "web/src/a.tsx": `t("Save"); t("{count} hosts"); msg("Cancel");` };
  const french = { "Cancel": "Annuler", "Save": "Enregistrer", "{count} hosts": "{count} hôtes" };

  test("nothing, when the code and the dictionary agree", () => {
    expect(checkParity({ sources: source, french })).toEqual([]);
  });

  test("a sentence with no French is named, with the file that uses it", () => {
    const { Save: _removed, ...without } = french;
    expect(checkParity({ sources: source, french: without })).toEqual(['fr.json: missing "Save" (used in web/src/a.tsx)']);
  });

  test("a French sentence nothing uses is reported, so the file does not fill up with dead entries", () => {
    expect(checkParity({ sources: source, french: { ...french, "Gone": "Parti" } })).toEqual([expect.stringContaining('unused "Gone"'), expect.stringContaining("out of order")]);
  });

  test("an empty or non-text translation is reported", () => {
    expect(checkParity({ sources: source, french: { ...french, Save: "  " } })).toEqual(['fr.json: empty or non-string value for "Save"']);
    expect(checkParity({ sources: source, french: { ...french, Save: 3 } })).toEqual(['fr.json: empty or non-string value for "Save"']);
  });

  test("a translation that loses or renames a placeholder is reported: a number would vanish from the screen", () => {
    expect(checkParity({ sources: source, french: { ...french, "{count} hosts": "hôtes" } })).toEqual(['fr.json: placeholders differ from the key\'s for "{count} hosts"']);
    expect(checkParity({ sources: source, french: { ...french, "{count} hosts": "{n} hôtes" } })).toEqual(['fr.json: placeholders differ from the key\'s for "{count} hosts"']);
  });

  test("a dictionary out of order is reported, and sorting it fixes that", () => {
    const unsorted = { "Save": "Enregistrer", "Cancel": "Annuler", "{count} hosts": "{count} hôtes" };
    expect(checkParity({ sources: source, french: unsorted }).join("\n")).toContain("out of order");
    expect(checkParity({ sources: source, french: JSON.parse(sortedDictionary(unsorted)) })).toEqual([]);
    expect(sortedDictionary({ b: "2", a: "1" })).toBe('{\n  "a": "1",\n  "b": "2"\n}\n');
  });

  test("a sentence the check cannot read is reported", () => {
    expect(checkParity({ sources: { "web/src/b.tsx": `t("a" + b)` }, french: {} })[0]).toContain("built by joining");
  });

  test("another language may be left empty: its screens are in English", () => {
    expect(checkParity({ sources: source, french, others: { es: {}, zh: {} } })).toEqual([]);
  });

  test("another language with one sentence must have them all, with their placeholders", () => {
    expect(checkParity({ sources: source, french, others: { es: { Save: "Guardar" } } })).toEqual([
      'es.json: missing "{count} hosts" (used in web/src/a.tsx)',
      'es.json: missing "Cancel" (used in web/src/a.tsx)',
    ]);
    const german = { "Cancel": "Abbrechen", "Save": "Speichern", "{count} hosts": "Hosts" };
    expect(checkParity({ sources: source, french, others: { de: german } })).toEqual(['de.json: placeholders differ from the key\'s for "{count} hosts"']);
    expect(checkParity({ sources: source, french, others: { de: { ...german, "{count} hosts": "{count} Hosts" } } })).toEqual([]);
  });

  test("a @@context in shared code is reported: the command line would print it", () => {
    const sources = { "src/shared/a.ts": `msg("Open@@state");` };
    expect(checkParity({ sources, french: { "Open@@state": "Ouvert" } })).toEqual([expect.stringContaining("@@context")]);
    expect(checkParity({ sources: { "web/src/a.ts": `t("Open@@state");` }, french: { "Open@@state": "Ouvert" } })).toEqual([]);
  });
});
