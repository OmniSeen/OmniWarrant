import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { msg, fill, formatNumber, say, setSharedTranslator } from "../src/shared/i18n-mark";
import { DEFAULT_LOCALE, LOCALES, LOCALE_STORAGE_KEY, intlTag, placeholders, savedLocale, translate } from "../web/src/i18n/translate";
import fr from "../web/src/i18n/locales/fr.json";
import { locale, setLocale, t, tServer, dateLocale } from "../web/src/i18n";
import { templates, translateServer } from "../web/src/i18n/server";
import { splitRich } from "../web/src/i18n/rich";
import { severityWord } from "../web/src/i18n/words";

/**
 * The translation layer: English is the key and the fallback, French is a dictionary, the language is a local choice that nothing
 * sends anywhere. The parity of the dictionary with the code is in i18n-parity.test.ts; the consent screen's own keys are in
 * i18n-consent.test.ts.
 */

const ROOT = resolve(import.meta.dir, "..");

describe("looking a sentence up", () => {
  const dictionary = { "Cancel": "Annuler", "{count} hosts": "{count} hôtes" };

  test("a translated sentence is the dictionary's", () => {
    expect(translate(dictionary, "Cancel")).toBe("Annuler");
  });

  test("a sentence with no entry is shown in English, never empty and never an error", () => {
    expect(translate(dictionary, "Not translated yet")).toBe("Not translated yet");
    expect(translate({}, "Cancel")).toBe("Cancel");
  });

  test("placeholders are filled, in the translation as in the English", () => {
    expect(translate(dictionary, "{count} hosts", { count: 3 })).toBe("3 hôtes");
    expect(translate({}, "{count} hosts", { count: 3 })).toBe("3 hosts");
  });

  test("a placeholder with no value stays as written, so a mistake shows", () => {
    expect(fill("{a} and {b}", { a: "x" })).toBe("x and {b}");
    expect(fill("{a}")).toBe("{a}");
  });

  test("a value is never read as markup or as another placeholder", () => {
    expect(fill("Hello {name}", { name: "{other} <b>" })).toBe("Hello {other} <b>");
  });

  test("the lookup is on the dictionary's own entries: nothing is inherited", () => {
    expect(translate({}, "constructor")).toBe("constructor");
    expect(translate({}, "__proto__")).toBe("__proto__");
    expect(translate({}, "toString")).toBe("toString");
    expect(translate({ constructor: "Constructeur" }, "constructor")).toBe("Constructeur");
  });

  test("placeholders are listed once each, in order", () => {
    expect(placeholders("{b} of {a} and {b}")).toEqual(["a", "b"]);
    expect(placeholders("none")).toEqual([]);
  });
});

describe("the languages", () => {
  test("English is the default, then French, Spanish, German and simplified Chinese, each named in its own language", () => {
    expect(DEFAULT_LOCALE).toBe("en");
    expect(LOCALES.map((entry) => [entry.code, entry.label])).toEqual([["en", "English"], ["fr", "Français"], ["es", "Español"], ["de", "Deutsch"], ["zh", "中文"]]);
  });

  test("a saved value stands for its language; nothing, or a value this version does not know, is English", () => {
    expect(savedLocale("fr")).toBe("fr");
    expect(savedLocale("en")).toBe("en");
    expect(savedLocale(null)).toBe("en");
    expect(savedLocale(undefined)).toBe("en");
    expect(savedLocale("es")).toBe("es");
    expect(savedLocale("de")).toBe("de");
    expect(savedLocale("zh")).toBe("zh");
    expect(savedLocale("it")).toBe("en");
    expect(savedLocale("FR")).toBe("en");
    expect(savedLocale("__proto__")).toBe("en");
  });

  test("the browser's language is not guessed: English is the default whatever the browser says (decision 4 of DECISIONS.md)", () => {
    const source = readFileSync(join(ROOT, "web/src/i18n/index.ts"), "utf8");
    expect(source).not.toContain("navigator");
  });

  test("dates follow the language: the tags for Intl", () => {
    expect(["en", "fr", "es", "de", "zh"].map((code) => intlTag(savedLocale(code)))).toEqual(["en-US", "fr-FR", "es-ES", "de-DE", "zh-CN"]);
  });
});

describe("the page without a window (tests, tools)", () => {
  test("the language is English, t() returns the sentence, and dates keep the browser's own format", () => {
    expect(locale).toBe("en");
    expect(t("Cancel")).toBe("Cancel");
    expect(t("{count} findings", { count: 2 })).toBe("2 findings");
    expect(dateLocale).toBeUndefined();
  });
});

describe("choosing a language", () => {
  const saved: Record<string, string> = {};
  let reloads = 0;
  const fakeWindow = (blocked = false) => {
    reloads = 0;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        setItem: (key: string, value: string) => { if (blocked) throw new Error("blocked"); saved[key] = value; },
        getItem: (key: string) => saved[key] ?? null,
      },
      location: { reload: () => { reloads += 1; } },
    };
  };
  afterEach(() => { delete (globalThis as { window?: unknown }).window; for (const key of Object.keys(saved)) delete saved[key]; });

  test("the choice is saved in this browser only, under its own key, and the page reloads to show it", () => {
    fakeWindow();
    setLocale("fr");
    expect(saved).toEqual({ [LOCALE_STORAGE_KEY]: "fr" });
    expect(LOCALE_STORAGE_KEY).toBe("omniwarrant-locale");
    expect(reloads).toBe(1);
  });

  test("choosing the language already shown does nothing", () => {
    fakeWindow();
    setLocale("en");
    expect(saved).toEqual({});
    expect(reloads).toBe(0);
  });

  test("a browser that keeps nothing keeps the page as it is: no reload that would change nothing", () => {
    fakeWindow(true);
    setLocale("fr");
    expect(reloads).toBe(0);
  });
});

describe("a page that has French saved", () => {
  // Each load gets its own copy of the module (a query string on the path), because the language is read once, when it loads.
  const load = async (tag: string, getItem: (key: string) => string | null) => {
    (globalThis as { window?: unknown }).window = { localStorage: { getItem } };
    (globalThis as { document?: unknown }).document = { documentElement: { lang: "en" } };
    try {
      const path = `../web/src/i18n/index.ts?${tag}`;
      return (await import(path)) as typeof import("../web/src/i18n/index");
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  };
  afterEach(() => { delete (globalThis as { document?: unknown }).document; });

  test("it answers in French, says so on the page, and formats dates in French", async () => {
    const french = await load("saved-french", (key) => (key === LOCALE_STORAGE_KEY ? "fr" : null));
    expect(french.locale).toBe("fr");
    expect(french.t("Cancel")).toBe("Annuler");
    expect(french.t("{count} findings", { count: 2 })).toBe("2 constats");
    expect(french.dateLocale).toBe("fr-FR");
    expect((globalThis as { document?: { documentElement: { lang: string } } }).document?.documentElement.lang).toBe("fr");
  });

  test("a sentence it has no French for is shown in English", async () => {
    const french = await load("saved-french-fallback", (key) => (key === LOCALE_STORAGE_KEY ? "fr" : null));
    expect(french.t("A sentence nobody has translated")).toBe("A sentence nobody has translated");
  });

  test("a value it does not know, or storage that cannot be read, is English", async () => {
    const unknown = await load("saved-unknown", () => "klingon");
    expect(unknown.locale).toBe("en");
    expect(unknown.t("Cancel")).toBe("Cancel");
    const blocked = await load("saved-blocked", () => { throw new Error("blocked"); });
    expect(blocked.locale).toBe("en");
    expect(blocked.t("Cancel")).toBe("Cancel");
  });
});

describe("the French dictionary", () => {
  const dictionary = fr as Record<string, string>;

  test("every entry is a non-empty sentence that keeps its placeholders", () => {
    for (const [key, value] of Object.entries(dictionary)) {
      expect(typeof value).toBe("string");
      expect(value.trim().length).toBeGreaterThan(0);
      expect(placeholders(value)).toEqual(placeholders(key));
    }
  });

  test("a sentence is translated, not copied, except for what is a name, a number or a literal example", () => {
    const same = Object.entries(dictionary).filter(([key, value]) => key === value).map(([key]) => key);
    // Words that are the same in both languages, and examples of what to type. Anything else left identical is an English sentence in the French file.
    const allowed = new Set([
      "Pentests", "Pentest", "Description", "Impact", "Menu", "Notes", "Type", "Standard", "Injection", "Validation", "Note", "Client", "2FA", "GitHub", "Clickjacking", "Cross-site scripting (XSS)", "Documentation", "Local", "{count} note", "{count} notes", "· {messageCount} message", "· {messageCount} messages",
      "name@example.com", "C:\\scans\\httpx.jsonl", "pay.example.com\n*.billing.example.com\n10.0.0.0/8", "/api/v2/payments/refund, status.example.com",
      "app.example.com, http://localhost:3000", "name@company.com", "staging.example.com, api.staging.example.com", "pay.example.com, *.billing.example.com, 10.0.0.0/8",
      "app.example.com\n*.staging.example.com\n203.0.113.0/24", "pay.example.com\n10.0.0.0/8", "curl 'https://app.example.com/me' -H 'cookie: session=…'",
      // Words French writes as English does, on their own or counted.
      "1 client", "1 mutation", "1 occurrence", "1 pentest", "1 route", "1 type", "{count} agent", "{count} agents", "{count} clients", "{count} min", "{count} minute", "{count} minutes",
      "{count} mutations", "{count} occurrences", "{count} passes", "{count} pentests", "{count} routes", "{count} types",
      "Actions", "Agents", "Budget", "Cache", "Clients", "Compaction", "Conditions", "Cross-site scripting", "Date", "Destination", "Source", "Docker buildx", "Format", "Instructions", "Journal", "Message", "Minimal", "Organisation",
      "Mutations", "Navigation", "OK", "Pages", "Pause", "Phase", "Route", "Routes", "Signature", "Source map", "Trace", "Types", "Verdict", "info", "ok", "tls",
      // Nothing but values and punctuation, or a name.
      "{confidence} ({note}).", "{window}, {compaction}.", "{role} (2FA)", "MCP", "Agent {number}",
    ]);
    expect(same.filter((key) => !allowed.has(key))).toEqual([]);
  });

  test("the file is plain data: only strings, no code, no address of any server", () => {
    const text = JSON.stringify(dictionary);
    // "http://" on its own names a scheme, and example.com is reserved for examples: neither is a server.
    expect(text).not.toMatch(/https?:\/\/(?!localhost|(?:app|api|staging)\.example\.com)[a-z0-9\[]/i);
    expect(Object.values(dictionary).every((value) => typeof value === "string")).toBe(true);
  });
});

describe("sentences with elements inside", () => {
  test("a sentence is cut at its placeholders and each element goes where its placeholder was", () => {
    expect(splitRich("Open {link} to see it", { link: "X" })).toEqual(["Open ", "X", " to see it"]);
  });

  test("a translation may put the element first: the order is the sentence's, not the code's", () => {
    expect(splitRich("{link} pour le voir", { link: "X" })).toEqual(["X", " pour le voir"]);
  });

  test("a placeholder with no element stays as written", () => {
    expect(splitRich("Open {other}", { link: "X" })).toEqual(["Open ", "{other}"]);
  });
});

describe("severity words", () => {
  test("a known level is its word, an unknown one is shown capitalized as it is", () => {
    expect(["critical", "high", "medium", "low"].map(severityWord)).toEqual(["Critical", "High", "Medium", "Low"]);
    expect(severityWord("info")).toBe("Info");
  });

  test("the French words are in the dictionary", () => {
    const dictionary = fr as Record<string, string>;
    expect(["Critical", "High", "Medium", "Low"].map((word) => dictionary[word])).toEqual(["Critique", "Élevée", "Moyenne", "Faible"]);
  });
});

describe("one English word, two meanings", () => {
  test("a @@context is never shown: English, and a language with no entry, show the word alone", () => {
    expect(translate({}, "Open@@state")).toBe("Open");
    expect(translate({ Open: "Ouvrir" }, "Open@@state")).toBe("Open");
    expect(translate({ Open: "Ouvrir", "Open@@state": "Ouvert" }, "Open@@state")).toBe("Ouvert");
    expect(translate({}, "{count} open@@hosts", { count: 2 })).toBe("2 open");
    expect(t("Open@@state")).toBe("Open");
  });
});

describe("sentences the server wrote", () => {
  const dictionary = {
    "Name who authorized this test.": "Indiquez qui a autorisé ce test.",
    "Scans cannot start yet: {reason}.": "Les analyses ne peuvent pas encore démarrer : {reason}.",
    "Docker is not running": "Docker n'est pas démarré",
    "{count} hosts": "{count} hôtes",
  };
  const known = templates(dictionary);
  const read = (message: string) => translateServer(dictionary, known, message);

  test("a sentence it knows is translated, alone or after the name of a field", () => {
    expect(read("Name who authorized this test.")).toBe("Indiquez qui a autorisé ce test.");
    expect(read("authorization.authorizedBy: Name who authorized this test.")).toBe("authorization.authorizedBy: Indiquez qui a autorisé ce test.");
  });

  test("a filled template is found again, and a part it knows is translated too", () => {
    expect(read("Scans cannot start yet: Docker is not running.")).toBe("Les analyses ne peuvent pas encore démarrer : Docker n'est pas démarré.");
    expect(read("Scans cannot start yet: no model.")).toBe("Les analyses ne peuvent pas encore démarrer : no model.");
  });

  test("a single word inside a message is data, and stays as it is", () => {
    const words = { "Sent with the header {name} as written.": "Envoyé avec l'en-tête {name} tel quel.", "Host": "Hôte" };
    expect(translateServer(words, templates(words), "Sent with the header Host as written.")).toBe("Envoyé avec l'en-tête Host tel quel.");
  });

  test("anything else is shown as it came: a short template does not swallow a message", () => {
    expect(read("The provider said: 12 hosts")).toBe("The provider said: 12 hosts");
    expect(read("Something new went wrong.")).toBe("Something new went wrong.");
    expect(read("12 hosts")).toBe("12 hosts");
  });

  test("in English the message is left as it is", () => {
    expect(tServer("Name who authorized this test.")).toBe("Name who authorized this test.");
  });
});

describe("sentences built by shared code", () => {
  afterEach(() => setSharedTranslator((key, vars) => fill(key, vars), "en-US"));

  test("are English until the dashboard installs its translator: the server, the command line and the tests read English", () => {
    expect(say("{count} hosts", { count: 3 })).toBe("3 hosts");
    expect(formatNumber(12000)).toBe("12,000");
  });

  test("follow the page's language once it has", () => {
    setSharedTranslator((key, vars) => translate({ "{count} hosts": "{count} hôtes" }, key, vars), "fr-FR");
    expect(say("{count} hosts", { count: 3 })).toBe("3 hôtes");
    expect(formatNumber(1.5)).toBe("1,5");
  });

  test("the dashboard installs it before anything else is loaded", () => {
    const main = readFileSync(join(ROOT, "web/src/main.tsx"), "utf8");
    expect(/^import .*$/m.exec(main)?.[0]).toBe('import "./i18n/install";');
  });
});

describe("marking a sentence", () => {
  test("msg() returns the sentence unchanged: it never translates, so server code can use it", () => {
    expect(msg("Name who authorized this test.")).toBe("Name who authorized this test.");
  });
});

describe("what the translation layer may not do", () => {
  const files = (dir: string): string[] => readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((name) => /\.(ts|tsx)$/.test(name)).map((name) => join(ROOT, dir, name));

  test("it makes no network request: the language is a local choice and nothing about it leaves the machine", () => {
    for (const file of [...files("web/src/i18n"), join(ROOT, "src/shared/i18n-mark.ts"), join(ROOT, "web/src/components/LanguageRow.tsx"), join(ROOT, "web/src/components/LanguageMenu.tsx")]) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|request\s*</);
    }
  });

  test("the choice is not in the server's settings: nothing is added to what the dashboard stores or sends", () => {
    const contracts = readFileSync(join(ROOT, "src/shared/contracts.ts"), "utf8");
    expect(contracts.toLowerCase()).not.toContain("locale");
  });
});
