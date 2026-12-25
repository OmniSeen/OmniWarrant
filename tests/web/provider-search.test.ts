import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { customRef, providerIds } from "../../src/shared/providers";
import { PROVIDER_PRESETS } from "../../web/src/provider-presets";
import { PROVIDER_SECTION_TEXT } from "../../web/src/components/ProviderGroupHead";
import { foldName, matchesProvider, providerSection, sectionProviders, type ProviderRowInfo } from "../../web/src/provider-search";

const web = join(import.meta.dir, "../../web/src");
const source = (file: string) => readFileSync(join(web, file), "utf8");

describe("which group a provider is in", () => {
  test("Claude Code and Codex are the subscriptions, and nothing else is", () => {
    expect(providerSection("claude-code")).toBe("subscription");
    expect(providerSection("codex")).toBe("subscription");
    expect(providerIds.filter((id) => providerSection(id) === "subscription").sort()).toEqual(["claude-code", "codex"]);
    for (const id of ["anthropic", "openai", "morph"]) expect(providerSection(id), id).toBe("key");
  });

  test("no hosted preset and no saved custom endpoint can fall in Subscription, whatever it is called", () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(providerSection(customRef(preset.key)), preset.label).toBe("key");
      // Not even by a key that is the name of a subscription.
      expect(["codex", "claude-code"], preset.label).not.toContain(preset.key);
      expect(providerSection(preset.key), preset.label).toBe("key");
    }
    for (const id of ["00000000-0000-4000-8000-000000000001", "codex", "claude-code", "new", "custom"]) {
      expect(providerSection(customRef(id)), id).toBe("key");
    }
  });
});

describe("the name a search compares", () => {
  test("has no capitals, accents or punctuation, and one space between words", () => {
    expect(foldName("  Zhipu   AI (China) ")).toBe("zhipu ai china");
    expect(foldName("MISTRÁL")).toBe("mistral");
    expect(foldName("Crème Brûlée Ünïcode")).toBe("creme brulee unicode");
    expect(foldName("Z.AI (GLM)")).toBe("zai glm");
    expect(foldName("IO.NET")).toBe("ionet");
    expect(foldName("302.AI")).toBe("302ai");
    expect(foldName("")).toBe("");
    expect(foldName(" ...  ")).toBe("");
  });

  test("keeps letters and digits of other scripts", () => {
    expect(foldName("通义千问 Qwen")).toBe("通义千问 qwen");
    expect(foldName("Ａｌｉｂａｂａ")).toBe("alibaba");
  });
});

describe("whether a typed name keeps a row", () => {
  test("a blank search keeps every row", () => {
    for (const query of ["", "   ", "\t", "...", " ( ) "]) expect(matchesProvider(query, ["Groq"]), JSON.stringify(query)).toBe(true);
    expect(matchesProvider("", [])).toBe(true);
  });

  test("ignores case and accents, in the typed name and in the row's", () => {
    expect(matchesProvider("GROQ", ["Groq"])).toBe(true);
    expect(matchesProvider("mistral", ["Mistral AI"])).toBe(true);
    expect(matchesProvider("mïstral", ["MISTRAL AI"])).toBe(true);
    expect(matchesProvider("mistral", ["Mistrál AI"])).toBe(true);
  });

  test("every word typed must be in the name, in any order, and a part of a word is enough", () => {
    expect(matchesProvider("ai mistral", ["Mistral AI"])).toBe(true);
    expect(matchesProvider("mis", ["Mistral AI"])).toBe(true);
    expect(matchesProvider("mistral together", ["Mistral AI"])).toBe(false);
    expect(matchesProvider("zai", ["Z.AI (GLM)"])).toBe(true);
    expect(matchesProvider("z.ai", ["Z.AI (GLM)"])).toBe(true);
  });

  test("a row answers to any of its names, but the words must all be in one of them", () => {
    expect(matchesProvider("groq", ["My fast endpoint", "Groq"])).toBe(true);
    expect(matchesProvider("fast groq", ["My fast endpoint", "Groq"])).toBe(false);
    expect(matchesProvider("groq", [])).toBe(false);
  });

  test("a name that is nowhere in the row keeps nothing", () => {
    expect(matchesProvider("zzz", ["OpenAI API"])).toBe(false);
  });
});

/** The rows of Settings · Provider as the page builds them: the built-in providers, the hosted presets, the endpoint-adding row. */
const rows: ProviderRowInfo[] = [
  { ref: "claude-code", names: ["Claude Code"] },
  { ref: "codex", names: ["Codex"] },
  { ref: "anthropic", names: ["Anthropic API"] },
  { ref: "openai", names: ["OpenAI API"] },
  { ref: "morph", names: ["Morph"] },
  ...PROVIDER_PRESETS.map((preset) => ({ ref: customRef(preset.key), names: [preset.label] })),
  { ref: customRef("11111111-1111-4111-8111-111111111111"), names: ["My own gateway"] },
  { ref: customRef("new"), names: ["Add custom endpoint"] },
];
const split = (query: string) => sectionProviders(rows, query, (row) => row);
const refs = (list: ProviderRowInfo[]) => list.map((row) => row.ref);

describe("the two groups and the search together", () => {
  test("with the field empty everything is shown, subscriptions first, and every row once", () => {
    const sections = split("");
    expect(refs(sections.subscription)).toEqual(["claude-code", "codex"]);
    expect(refs(sections.key)).toEqual(refs(rows).filter((ref) => ref !== "claude-code" && ref !== "codex"));
    expect(sections.subscription.length + sections.key.length).toBe(rows.length);
    expect(sections.noMatch).toBe(false);
    // The built-in rows the page always shows are all there, as is the row that adds an endpoint.
    for (const ref of ["claude-code", "codex", "anthropic", "openai", "morph", customRef("new")]) expect(refs([...sections.subscription, ...sections.key])).toContain(ref);
  });

  test("the rows that are not accounts, the endpoint-adding row included, are all in API keys", () => {
    const sections = split("");
    expect(sections.key.some((row) => row.names.includes("Add custom endpoint"))).toBe(true);
    expect(sections.key.filter((row) => PROVIDER_PRESETS.some((preset) => customRef(preset.key) === row.ref))).toHaveLength(PROVIDER_PRESETS.length);
    expect(sections.subscription.every((row) => row.ref === "claude-code" || row.ref === "codex")).toBe(true);
  });

  test("a name in one group leaves the other empty, so its title goes with it", () => {
    const claude = split("claude");
    expect(refs(claude.subscription)).toEqual(["claude-code"]);
    expect(claude.key).toEqual([]);
    expect(claude.noMatch).toBe(false);

    const groq = split("GROQ");
    expect(groq.subscription).toEqual([]);
    expect(refs(groq.key)).toEqual([customRef("groq")]);
    expect(groq.noMatch).toBe(false);
  });

  test("a name found in both groups fills both", () => {
    // "code" is in Claude Code and in Codex ("Codex" has "code"), and in no key row.
    expect(refs(split("code").subscription)).toEqual(["claude-code", "codex"]);
    // "ai" is in no subscription's name but in many keys'.
    const ai = split("ai");
    expect(ai.subscription).toEqual([]);
    expect(ai.key.length).toBeGreaterThan(10);
  });

  test("the message is for when both groups are empty, and only for a typed name", () => {
    const none = split("no provider has this name");
    expect(none.subscription).toEqual([]);
    expect(none.key).toEqual([]);
    expect(none.noMatch).toBe(true);
    for (const query of ["claude", "groq", "", "   "]) expect(split(query).noMatch, JSON.stringify(query)).toBe(false);
    expect(sectionProviders([], "", (row: ProviderRowInfo) => row).noMatch).toBe(false);
  });

  test("the endpoint-adding row is found by its own name like any other", () => {
    expect(refs(split("custom endpoint").key)).toContain(customRef("new"));
    expect(refs(split("groq").key)).not.toContain(customRef("new"));
  });

  test("a preset's name is found whichever name a saved endpoint of it shows", () => {
    const saved: ProviderRowInfo[] = [{ ref: customRef("22222222-2222-4222-8222-222222222222"), names: ["Renamed", "Groq"] }];
    expect(sectionProviders(saved, "groq", (row) => row).key).toHaveLength(1);
    expect(sectionProviders(saved, "renamed", (row) => row).key).toHaveLength(1);
  });

  test("it only reads the rows it is given and keeps their order", () => {
    const given = [...rows];
    split("a");
    expect(given).toEqual(rows);
    const kept = refs(split("ai").key);
    expect(kept).toEqual(refs(rows).filter((ref) => kept.includes(ref)));
  });
});

describe("the screens", () => {
  test("the two groups are titled and explained as the owner worded them", () => {
    expect(PROVIDER_SECTION_TEXT.subscription).toEqual({
      title: "Subscription",
      note: "Sign in with the official program you already use. Your plan's usage limits apply, and OmniWarrant stores no key.",
    });
    expect(PROVIDER_SECTION_TEXT.key).toEqual({
      title: "API keys",
      note: "Pay per use with a key from the provider. The key is saved on this machine.",
    });
  });

  test("Settings · Provider and first-run setup both show them through the one rule and the one heading", () => {
    for (const file of ["components/ProviderSettings.tsx", "components/Onboarding.tsx"]) {
      const text = source(file);
      expect(text, file).toContain("<ProviderGroupHead section={section} />");
      expect(text, file).toContain("providerSectionTitle(section)");
    }
    expect(source("components/ProviderSettings.tsx")).toContain("sectionProviders(");
    expect(source("components/Onboarding.tsx")).toContain("providerSection(");
  });

  test("the search field only sets the search: it does not touch which row is open", () => {
    const settings = source("components/ProviderSettings.tsx");
    expect(settings).toContain('<SearchField value={query} onChange={setQuery} placeholder={t("Find a provider")} />');
    // The only things that write the open row are the rows themselves and a link to a model's price.
    const writers = [...settings.matchAll(/setExpanded\(/g)].length;
    expect(writers).toBeGreaterThan(0);
    expect(settings).not.toMatch(/setQuery\([^)]*\)[^;\n]*setExpanded|setExpanded\([^)]*\)[^;\n]*setQuery\((?!"")/);
  });
});

describe("Claude Code under the name other tools give it", () => {
  test("is found by \"claude agent\", and shows that name on its row and in first-run setup", async () => {
    expect(matchesProvider("claude agent", ["Claude Code", "Claude Agent"])).toBe(true);
    const settings = await Bun.file(`${import.meta.dir}/../../web/src/components/ProviderSettings.tsx`).text();
    expect(settings).toContain('{ref === "claude-code" && <span className="provider-badge">{CLAUDE_AGENT}</span>}');
    expect(settings).toContain('entry.ref === "claude-code" ? [CLAUDE_AGENT]');
    const onboarding = await Bun.file(`${import.meta.dir}/../../web/src/components/Onboarding.tsx`).text();
    expect(onboarding).toContain("Claude Code (Claude Agent)");
  });
});
