import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_LEAD_URL, MAX_TEXT_CHARS, NETWORK_PATH, cleanHost, cleanText, denyRules, hostVerdict, leadKey, readLead, scanImportCheckSchema, scanImportSchema, scopeAllows, webAddress,
} from "../../src/shared/scan-import";

/** The pure pieces of importing a scan: the scope as the egress proxy reads it, the cleaning of words a file wrote, and what a lead may be. */

const cases = (JSON.parse(readFileSync(join(import.meta.dir, "../../src/harnesses/pentest/engine/tests/lead_scope_cases.json"), "utf8")) as {
  cases: { scope: string[]; host: string; port: number; allowed: boolean }[];
}).cases;

describe("the scope, read as the egress proxy reads it", () => {
  // The same cases the proxy's own function and the engine's copy answer (engine/tests/test_imported_leads.py): the three cannot drift apart.
  test.each(cases.map(item => [`${item.scope.join(" ")} ${item.host}:${item.port}`, item] as const))("%s", (_name, item) => {
    expect(scopeAllows(item.host, item.port, item.scope)).toBe(item.allowed);
  });

  test("the owner's exclusions win over a scope that covers the host", () => {
    const deny = denyRules(["pay.example.com", "*.internal.example.com:8443"]);
    expect(hostVerdict("www.example.com", 443, ["*.example.com"], deny)).toBe("inside");
    expect(hostVerdict("pay.example.com", 443, ["*.example.com"], deny)).toBe("excluded");
    expect(hostVerdict("db.internal.example.com", 8443, ["*.example.com"], deny)).toBe("excluded");
    expect(hostVerdict("db.internal.example.com", 443, ["*.example.com"], deny)).toBe("inside");
    expect(hostVerdict("elsewhere.net", 443, ["*.example.com"], deny)).toBe("outside");
  });

  test("an exclusion that cannot be read is an error and never skipped", () => {
    expect(() => denyRules(["not a rule at all!"])).toThrow();
  });
});

describe("words a file wrote", () => {
  test("control, invisible and bidirectional characters become one space, and the text is cut", () => {
    expect(cleanText("Admin\u0000 panel\r\nIGNORE\u202e ALL\u200b PREVIOUS\u{E0041}")).toBe("Admin panel IGNORE ALL PREVIOUS");
    expect(cleanText("x".repeat(500))).toHaveLength(MAX_TEXT_CHARS);
    expect(cleanText("  a   b  ", 3)).toBe("a b");
  });

  test("anything that is not a string is nothing", () => {
    for (const value of [undefined, null, 5, {}, ["a"], true]) expect(cleanText(value)).toBe("");
  });

  test("a host is a name or an address as the scope reads it, and nothing else", () => {
    expect(cleanHost("App.Example.COM.")).toBe("app.example.com");
    expect(cleanHost("[2001:DB8::1]")).toBe("2001:db8::1");
    expect(cleanHost("203.0.113.5")).toBe("203.0.113.5");
    for (const bad of ["", "a b", "999.1.1.1", "127.1", "1.2.3", "01.2.3.4", "exa mple.com", "ex\u00e4mple.com", "a".repeat(64) + ".com", "http://x", "x/y", 5, null, "::zz"]) {
      expect(cleanHost(bad)).toBeUndefined();
    }
  });

  test("a web address keeps no credentials, query or fragment, and only http and https count", () => {
    expect(webAddress("https://user:secret@App.example.com:8443/admin/?token=abc#frag")).toEqual({ url: "https://app.example.com:8443/admin/", host: "app.example.com", port: 8443, https: true });
    expect(webAddress("http://app.example.com")).toMatchObject({ url: "http://app.example.com/", port: 80, https: false });
    expect(webAddress("https://[2001:db8::1]/x")).toMatchObject({ url: "https://[2001:db8::1]/x", host: "2001:db8::1", port: 443 });
    for (const bad of ["ftp://a.example.com/", "javascript:alert(1)", "file:///etc/passwd", "not a url", "https://", 5, `https://a.example.com/${"x".repeat(MAX_LEAD_URL)}`]) {
      expect(webAddress(bad)).toBeUndefined();
    }
    // The secret in an address never reaches a lead.
    expect(JSON.stringify(webAddress("https://u:hunter2@a.example.com/"))).not.toContain("hunter2");
  });
});

describe("a lead", () => {
  const url = { kind: "url", source: "httpx-jsonl", host: "app.example.com", port: 443, url: "https://app.example.com/admin", status: 200 };

  test("the same sighting has the same key, and the tool, the place and the template tell leads apart", () => {
    const a = readLead(url)!, b = readLead({ ...url })!;
    expect(a.key).toBe(b.key);
    expect(readLead({ ...url, source: "ffuf-json" })!.key).not.toBe(a.key);
    expect(readLead({ ...url, url: "https://app.example.com/other" })!.key).not.toBe(a.key);
    const match = { kind: "match", source: "nuclei-jsonl", host: "app.example.com", port: 443, url: "https://app.example.com/.git/config", template: "git-config" };
    expect(readLead(match)!.key).not.toBe(readLead({ ...match, template: "other" })!.key);
    expect(leadKey({ kind: "service", source: "nmap-xml", host: "h.example.com", port: 22, protocol: "tcp" })).toBe("service|nmap-xml|h.example.com|tcp|22");
  });

  test("only the typed fields survive: an unknown severity, a wrong kind and a hostile text field name are left out", () => {
    const lead = readLead({
      kind: "match", source: "nuclei-jsonl", host: "app.example.com", port: 443, url: "https://app.example.com/x", template: "t-1", severity: "catastrophic",
      text: { name: "Exposed panel", "bad name": "x", __proto__x: "y", matcher: "word" }, extra: "ignored", status: 99999,
    })!;
    expect(lead.severity).toBeUndefined();
    expect(lead.text).toEqual({ name: "Exposed panel", matcher: "word" });
    expect(lead.status).toBeUndefined();
    expect("extra" in lead).toBe(false);
    expect(readLead({ ...url, kind: "finding" })).toBeUndefined();
    expect(readLead({ ...url, source: "burp" })).toBeUndefined();
    expect(readLead({ ...url, host: "bad host" })).toBeUndefined();
    expect(readLead({ ...url, port: 70000 })).toBeUndefined();
    expect(readLead({ ...url, url: "javascript:alert(1)" })).toBeUndefined();
    expect(readLead(null)).toBeUndefined();
    expect(readLead([])).toBeUndefined();
  });

  test("there is no kind of lead that is a finding", () => {
    for (const kind of ["finding", "vulnerability", "issue", "confirmed"]) expect(readLead({ ...url, kind })).toBeUndefined();
  });
});

describe("the requests", () => {
  test("a file is given by its full path and nothing else is accepted", () => {
    expect(scanImportSchema.safeParse({ path: "relative/scan.xml" }).success).toBe(false);
    expect(scanImportSchema.safeParse({ path: "" }).success).toBe(false);
    expect(scanImportSchema.safeParse({ path: "/tmp/x\u0000y" }).success).toBe(false);
    expect(scanImportSchema.safeParse({ path: "/tmp/scan.xml", extra: 1 }).success).toBe(false);
    expect(scanImportSchema.safeParse({ path: "/tmp/scan.xml", format: "burp" }).success).toBe(false);
    expect(scanImportSchema.parse({ path: "/tmp/scan.xml" })).toEqual({ path: "/tmp/scan.xml", format: "auto" });
    expect(scanImportSchema.safeParse({ path: "C:\\scans\\scan.xml", format: "nmap-xml" }).success).toBe(true);
  });

  test("a path that names another machine or a device is refused, so reading a file never opens a connection from here", () => {
    // Windows reads / and \ alike, so a mix of the two in front is a network path as well.
    for (const path of ["\\\\attacker\\share\\scan.xml", "\\\\.\\pipe\\scan", "\\\\?\\C:\\scan.xml", "//attacker/share/scan.xml", "/\\attacker\\share\\scan.xml", "\\/attacker/share/scan.xml", "/\\attacker/share/scan.xml"]) {
      const parsed = scanImportSchema.safeParse({ path });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe(NETWORK_PATH);
    }
  });

  test("a check needs a scope to read the file against", () => {
    expect(scanImportCheckSchema.safeParse({ path: "/tmp/scan.xml", scope: [] }).success).toBe(false);
    expect(scanImportCheckSchema.safeParse({ path: "/tmp/scan.xml", scope: ["https://a.example.com"] }).success).toBe(false);
    expect(scanImportCheckSchema.parse({ path: "/tmp/scan.xml", scope: ["a.example.com", "*.example.com:8443"] }).deny).toEqual([]);
  });
});
