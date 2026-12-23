import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import cases from "../src/harnesses/pentest/engine/tests/cwe_cases.json";
import cwe from "../src/harnesses/pentest/engine/src/ph4/assets/knowledge/cwe.json";
import wstg from "../src/harnesses/pentest/engine/src/ph4/assets/knowledge/wstg.json";
import extra from "../src/harnesses/pentest/engine/src/ph4/assets/knowledge/cwe-extra-ids.json";
import aliases from "../src/harnesses/pentest/engine/src/ph4/assets/knowledge/cwe-aliases.json";
import { catalogue, cweInfo, loadCatalogue, lookupKnowledge, normalizeCwe, vetCwe, KnowledgeError, type KnowledgeFiles } from "../src/core/knowledge";
import { chatToolSet, confirmedTools, runChatTool, type ChatActions } from "../src/core/chat-tools";
import { UntrustedReads, ownDataTools } from "../src/core/chat-approvals";
import { cweUrl } from "../src/shared/knowledge";

const ASSETS = resolve(import.meta.dir, "../src/harnesses/pentest/engine/src/ph4/assets/knowledge");
const files = (): KnowledgeFiles => structuredClone({ cwe, wstg, extra, aliases }) as KnowledgeFiles;

describe("the catalogue's data", () => {
  test("holds both catalogues with their sources, licences and links", () => {
    const book = catalogue();
    expect(book.sources.cwe.entries.length).toBeGreaterThanOrEqual(900);
    expect(book.sources.wstg.entries.length).toBeGreaterThanOrEqual(100);
    expect(cwe.license).toBe("MITRE CWE Terms of Use");
    expect(wstg.license).toBe("CC-BY-SA-4.0");
    for (const entry of [...book.sources.cwe.entries, ...book.sources.wstg.entries]) {
      expect(entry.name.trim()).not.toBe("");
      expect(entry.url.startsWith("https://")).toBe(true);
    }
    // A CWE's link is built from its number, so the data cannot point a chip anywhere else.
    for (const entry of book.sources.cwe.entries) expect(entry.url).toBe(cweUrl(Number(entry.id.split("-")[1])));
    // The licence texts travel with the data they cover.
    expect(readFileSync(join(ASSETS, "licenses", "CWE-TERMS.txt"), "utf8")).toContain("reproduce MITRE's copyright designation");
    expect(readFileSync(join(ASSETS, "licenses", "WSTG-LICENSE.txt"), "utf8")).toContain("Attribution-ShareAlike 4.0 International");
  });

  test("is described by its manifest, and a file edited by hand instead of regenerated is caught", () => {
    const manifest = JSON.parse(readFileSync(join(ASSETS, "sources.json"), "utf8")) as { sources: Record<string, unknown>[] };
    expect(manifest.sources.map(item => item.source)).toEqual(["cwe", "wstg"]);
    for (const item of manifest.sources) {
      const file = JSON.parse(readFileSync(join(ASSETS, String(item.data_file)), "utf8"));
      expect(item).toMatchObject({ entries: file.entries.length, license: file.license, source_url: file.source_url, retrieved_at: file.retrieved_at, sha256: file.sha256 });
      const bytes = readFileSync(join(ASSETS, String(item.data_file))).toString("latin1").replace(/\r\n/g, "\n");
      expect(item.data_sha256).toBe(createHash("sha256").update(Buffer.from(bytes, "latin1")).digest("hex"));
    }
  });

  test("names the weaknesses the severity floors and the common reports rely on", () => {
    const book = catalogue();
    const floors = [77, 78, 94, 95, 917, 1336, 287, 288, 290, 347, 565, 89, 90, 643, 943, 22, 23, 36, 73, 611, 918, 502, 434, 284, 285, 639, 862, 863, 269, 266, 915, 640, 620];
    for (const number of [...floors, 20, 79, 200, 209, 306, 307, 352, 601, 798, 942, 1021, 1275]) expect(book.sources.cwe.byId.has(`CWE-${number}`)).toBe(true);
  });

  test("lists the real CWE numbers the snapshot leaves out, and every alias points into it", () => {
    const book = catalogue();
    for (const number of [613, 264, 16, 310]) {
      expect(book.extraIds.has(number)).toBe(true);
      expect(book.sources.cwe.byId.has(`CWE-${number}`)).toBe(false);
    }
    expect(book.aliases.size).toBeGreaterThanOrEqual(50);
    for (const [name, numbers] of book.aliases) for (const number of numbers) expect(book.sources.cwe.byId.has(`CWE-${number}`), `${name} -> CWE-${number}`).toBe(true);
  });

  test("a damaged pack is refused, and the message says what is wrong", () => {
    expect(() => loadCatalogue(files())).not.toThrow();
    const broken = (change: (pack: Record<keyof KnowledgeFiles, any>) => void, message: string) => {
      const pack = files() as Record<keyof KnowledgeFiles, any>;
      change(pack);
      expect(() => loadCatalogue(pack)).toThrow(message);
    };
    broken(pack => pack.cwe.entries.push({ ...pack.cwe.entries[0] }), "lists CWE-5 twice");
    broken(pack => { pack.wstg.source = "cwe"; }, "does not declare source");
    broken(pack => { pack.wstg.entries = []; }, "no entries");
    broken(pack => pack.cwe.entries.push({ id: "CWE-7000", name: " " }), "without an id or a name");
    broken(pack => pack.cwe.entries.push({ id: "T1190", name: "x", url: "u" }), "not a CWE id");
    broken(pack => { pack.extra.ids = [0, "16"]; }, "positive numbers");
    broken(pack => { pack.aliases.aliases["made up"] = [999999]; }, "which cwe.json does not have");
    broken(pack => { pack.aliases.aliases["SQL Injection!"] = [89]; }, "not written in lower case words");
    broken(pack => { pack.aliases.aliases = {}; }, "table of aliases");
  });

  test("is read from the program and needs no network: the module reaches for neither a socket nor a file", () => {
    const source = readFileSync(resolve(import.meta.dir, "../src/core/knowledge.ts"), "utf8");
    const imports = [...source.matchAll(/^import .* from "([^"]+)"/gm)].map(match => match[1]!);
    expect(imports.filter(path => !path.endsWith(".json"))).toEqual(["../shared/knowledge"]);
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|Bun\.(spawn|file|write)|node:/);
  });
});

describe("checking the CWE a model wrote", () => {
  test("reads the number out of the way it was written, as the engine does", () => {
    for (const [text, number] of Object.entries(cases.normalize)) expect(normalizeCwe(text) ?? null, JSON.stringify(text)).toBe(number);
    expect(normalizeCwe(undefined)).toBeUndefined();
    expect(normalizeCwe(null)).toBeUndefined();
    expect(normalizeCwe(79)).toBe(79);
    expect(normalizeCwe({})).toBeUndefined();
  });

  test("names it, lists it, or replaces it by CWE-0 and keeps the claim, as the engine does", () => {
    for (const [text, expected] of Object.entries(cases.vet) as [string, { cwe: string; status: string; name?: string; claimed?: string }][]) {
      const vetting = vetCwe(text);
      expect(vetting, JSON.stringify(text)).toMatchObject({ cwe: expected.cwe, status: expected.status });
      expect(vetting.name).toBe(expected.name);
      expect(vetting.claimed).toBe(expected.claimed);
      expect(vetting.url).toBe(vetting.status === "known" || vetting.status === "listed" ? cweUrl(Number(vetting.cwe.split("-")[1])) : undefined);
    }
  });

  test("shows what to put beside a finding's CWE, including one saved before the check existed", () => {
    expect(cweInfo("CWE-639")).toEqual({ id: "CWE-639", status: "known", name: "Authorization Bypass Through User-Controlled Key", url: "https://cwe.mitre.org/data/definitions/639.html" });
    expect(cweInfo("CWE-613")).toEqual({ id: "CWE-613", status: "listed", url: "https://cwe.mitre.org/data/definitions/613.html" });
    expect(cweInfo("CWE-0", "CWE-424242")).toEqual({ id: "CWE-0", status: "unrecognised", claimed: "CWE-424242" });
    expect(cweInfo("CWE-0")).toEqual({ id: "CWE-0", status: "none" });
    expect(cweInfo("")).toEqual({ id: "CWE-0", status: "none" });
    // An older scan holds the number itself: it is shown as not valid, and nothing rewrites it.
    expect(cweInfo("CWE-424242")).toEqual({ id: "CWE-424242", status: "unrecognised", claimed: "CWE-424242" });
    // What a report says it claimed is only ever a CWE number; anything else is dropped.
    expect(cweInfo("CWE-0", "<script>alert(1)</script>")).toEqual({ id: "CWE-0", status: "none" });
  });
});

describe("looking things up", () => {
  test("answers an id first, then keywords, five at a time and never more than twenty, as the engine does", () => {
    for (const item of cases.lookup as { source: string; query: string; limit?: number; only?: string; first?: string; returned?: number; total_more_than?: number; note_contains?: string }[]) {
      const answer = lookupKnowledge(item.source, item.query, item.limit);
      const ids = answer.matches.map(match => match.id), label = `${item.source}:${item.query}`;
      if (item.only) { expect(ids, label).toEqual([item.only]); expect(answer.total).toBe(1); }
      if (item.first) expect(ids[0], label).toBe(item.first);
      if (item.returned !== undefined) expect(ids.length, label).toBe(item.returned);
      if (item.total_more_than !== undefined) expect(answer.total, label).toBeGreaterThan(item.total_more_than);
      if (item.note_contains) expect(answer.note).toContain(item.note_contains); else expect(answer.note).toBeUndefined();
      expect(answer.source as string).toBe(item.source);
      expect(answer.source_info.license).not.toBe("");
    }
  });

  test("gives each match what is needed to cite it, and credits the source whose text it is", () => {
    const [sql] = lookupKnowledge("cwe", "CWE-89").matches;
    expect(sql).toMatchObject({ id: "CWE-89", url: "https://cwe.mitre.org/data/definitions/89.html", category: ["Base"], truncated: true });
    expect(sql!.name.endsWith("SQL Command")).toBe(true);
    expect(sql!.description!.length).toBeLessThanOrEqual(300);
    const [guide] = lookupKnowledge("wstg", "WSTG-ATHN-01").matches;
    expect(guide).toMatchObject({ name: "Default Credentials" });
    expect(guide!.url.startsWith("https://wstg.owasp.org/")).toBe(true);
    expect(lookupKnowledge("wstg", "session").source_info.license).toBe("CC-BY-SA-4.0");
    expect(lookupKnowledge("cwe", "session").source_info.license).toBe("MITRE CWE Terms of Use");
  });

  test("explains a call it cannot answer, and takes an odd limit as the default", () => {
    expect(() => lookupKnowledge("attack", "T1190")).toThrow(KnowledgeError);
    expect(() => lookupKnowledge("attack", "T1190")).toThrow("unknown source 'attack'; use one of: cwe, wstg");
    expect(() => lookupKnowledge("cwe", "   ")).toThrow("query is required");
    expect(() => lookupKnowledge("cwe", "x".repeat(201))).toThrow("too long");
    expect(lookupKnowledge("CWE", "cwe-79").matches[0]!.id).toBe("CWE-79");
    for (const limit of [undefined, 0, -3, 2.5, Number.NaN]) expect(lookupKnowledge("cwe", "improper", limit).matches).toHaveLength(5);
    expect(lookupKnowledge("cwe", "improper", 1000).matches).toHaveLength(20);
  });
});

describe("the Assistant's knowledge_lookup tool", () => {
  const actions = {} as ChatActions;

  test("is a read the Assistant can make at once: not confirmed, and not a read of outside text", () => {
    const tool = chatToolSet(false).definitions.find(item => item.name === "knowledge_lookup")!;
    expect(tool).toBeDefined();
    expect(Object.keys(tool.parameters.properties).sort()).toEqual(["limit", "query", "source"]);
    expect(confirmedTools.has("knowledge_lookup")).toBe(false);
    expect(ownDataTools.has("knowledge_lookup")).toBe(true);
    const reads = new UntrustedReads();
    reads.note("knowledge_lookup");
    expect(reads.any).toBe(false);
  });

  test("answers from the embedded catalogue, in a chat limited to one project too", async () => {
    const { result, step } = await runChatTool(actions, "knowledge_lookup", { source: "cwe", query: "IDOR", limit: 3 });
    expect((result as { matches: { id: string }[] }).matches[0]!.id).toBe("CWE-639");
    expect(step).toBe("Looked up CWE-639");
    const scoped = await runChatTool(actions, "knowledge_lookup", { source: "wstg", query: "default credentials", limit: 5 }, { root: "/project", project: "shop" });
    expect(scoped.step).toBe("Searched the OWASP testing guide for “default credentials”");
    expect((scoped.result as { matches: { id: string }[] }).matches[0]!.id).toBe("WSTG-ATHN-01");
    await expect(runChatTool(actions, "knowledge_lookup", { source: "cwe", query: "  ", limit: 5 })).rejects.toThrow("query is required");
  });

  test("tells the Assistant a finding's CWE by name, and finds a finding by that name", async () => {
    const code = { key: "s:f", title: "Orders readable by anyone", severity: "high", status: "open", validation: "validated", project: "shop", root: "/shop", file: "orders.ts", line: 2, cwe: "CWE-639", cweInfo: cweInfo("CWE-639") };
    const bare = { ...code, key: "s:g", title: "Old finding", cwe: "CWE-79", cweInfo: undefined };
    const fake = { listFindings: async () => [code, bare], pentests: { findings: async () => [] } } as unknown as ChatActions;
    const listed = await runChatTool(fake, "list_findings", { source: "all", project: "", severity: "all", status: "all", query: "user-controlled key", limit: 10 });
    const rows = (listed.result as { findings: { key: string; cweName?: string }[] }).findings;
    expect(rows.map(row => row.key)).toEqual(["s:f"]);
    expect(rows[0]!.cweName).toBe("Authorization Bypass Through User-Controlled Key");
    const all = await runChatTool(fake, "list_findings", { source: "all", project: "", severity: "all", status: "all", query: "", limit: 10 });
    expect((all.result as { findings: Record<string, unknown>[] }).findings.find(row => row.key === "s:g")).not.toHaveProperty("cweName");
  });
});
