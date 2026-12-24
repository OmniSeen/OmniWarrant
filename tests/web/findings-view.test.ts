import { describe, expect, test } from "bun:test";
import {
  countsLabel, foundAtOf, groupChoices, groupFindings, groupInfoOf, groupTitle, hostFilterOptions, hostName, hostOfFinding, matchesHost, matchesType,
  resolveFilter, resolveGroupBy, severityCounts, typeFilterOptions, weaknessOf, type InboxFinding,
} from "../../web/src/findings-view";
import { codeFinding, pentestFinding, SCAN_ID } from "../export-fixture";

const OTHER_SCAN = "1766500000000-def456";
const OTHER_RUN = "1b2c3d4e-2222-4333-8444-555566667777";

describe("the host a finding was found on", () => {
  test("reads a host, a host with a port and an address, and nothing else", () => {
    expect(hostName("Shop.Example.com")).toBe("shop.example.com");
    expect(hostName("localhost:3000")).toBe("localhost:3000");
    expect(hostName("https://API.example.com:8443/v1")).toBe("api.example.com:8443");
    expect(hostName("")).toBe("");
    expect(hostName("not a host")).toBe("");
    expect(hostName("https://")).toBe("");
  });

  test("a pentest finding uses the host it records, else the one in its endpoint, else its target's", () => {
    expect(hostOfFinding(pentestFinding({ host: "Api.Example.com" }))).toBe("api.example.com");
    expect(hostOfFinding(pentestFinding({ host: "", endpoint: "GET https://shop.example.com/api/orders/1" }))).toBe("shop.example.com");
    expect(hostOfFinding(pentestFinding({ endpoint: "GET /api/invoices/2" }))).toBe("staging.example.com");
  });

  test("a code finding has none: a scan reads source and contacts nothing", () => {
    expect(hostOfFinding(codeFinding())).toBe("");
  });
});

describe("the weakness a finding is filed under", () => {
  test("is its CWE, with the name the catalogue gave it, the same for both harnesses", () => {
    const named = { id: "CWE-639", status: "known" as const, name: "Authorization Bypass Through User-Controlled Key", url: "https://cwe.mitre.org/data/definitions/639.html" };
    expect(weaknessOf(codeFinding({ cwe: "CWE-639", cweInfo: named }))).toEqual({ key: "CWE-639", label: "CWE-639 · Authorization Bypass Through User-Controlled Key" });
    expect(weaknessOf(pentestFinding({ cwe: "CWE-639" })).key).toBe("CWE-639");
    expect(weaknessOf(codeFinding({ cwe: "CWE-639" }))).toEqual({ key: "CWE-639", label: "CWE-639" });
  });

  test("falls back on the class the tester named when a pentest finding has no usable CWE, and on none for a code finding", () => {
    expect(weaknessOf(pentestFinding({ cwe: "CWE-0", vulnerability_class: "  Blind   SQL injection " }))).toEqual({ key: "class:blind sql injection", label: "Blind SQL injection" });
    expect(weaknessOf(pentestFinding({ cwe: "CWE-0", vulnerability_class: "" })).key).toBe("none");
    expect(weaknessOf(codeFinding({ cwe: "CWE-0" })).key).toBe("none");
  });
});

describe("the type and host filters", () => {
  const list: InboxFinding[] = [
    codeFinding({ id: "a", cwe: "CWE-79" }),
    codeFinding({ id: "b", cwe: "CWE-639" }),
    pentestFinding({ id: "c", cwe: "CWE-639", host: "shop.example.com" }),
    pentestFinding({ id: "d", cwe: "CWE-639", host: "shop.example.com" }),
    pentestFinding({ id: "e", cwe: "CWE-89", host: "api.example.com" }),
  ];

  test("offer what the list holds, the most frequent first, with how many each has", () => {
    expect(typeFilterOptions(list)).toEqual([
      { value: "all", label: "Any" },
      { value: "CWE-639", label: "CWE-639 (3)" },
      { value: "CWE-79", label: "CWE-79 (1)" },
      { value: "CWE-89", label: "CWE-89 (1)" },
    ]);
    expect(hostFilterOptions(list)).toEqual([
      { value: "all", label: "Any" },
      { value: "shop.example.com", label: "shop.example.com (2)" },
      { value: "api.example.com", label: "api.example.com (1)" },
    ]);
  });

  test("a list of code findings has no host to offer", () => {
    expect(hostFilterOptions(list.slice(0, 2))).toEqual([{ value: "all", label: "Any" }]);
  });

  test("keep what matches, and a code finding never passes a host", () => {
    expect(list.filter((finding) => matchesType(finding, "CWE-639")).map((finding) => finding.id)).toEqual(["b", "c", "d"]);
    expect(list.filter((finding) => matchesHost(finding, "shop.example.com")).map((finding) => finding.id)).toEqual(["c", "d"]);
    expect(list.filter((finding) => matchesHost(finding, "all"))).toHaveLength(5);
    expect(list.filter((finding) => matchesType(finding, "all"))).toHaveLength(5);
  });

  test("a filter this list does not offer (a link made for another list) filters nothing", () => {
    const options = typeFilterOptions(list);
    expect(resolveFilter(options, "CWE-89")).toBe("CWE-89");
    expect(resolveFilter(options, "CWE-1")).toBe("all");
    expect(resolveFilter(options, "")).toBe("all");
  });
});

describe("the groups", () => {
  const first = codeFinding({ id: "a", severity: "low" });
  const second = codeFinding({ id: "b", severity: "critical", key: `${OTHER_SCAN}:b`, scanId: OTHER_SCAN, project: "admin", root: "/home/ana/projects/admin" });
  const third = pentestFinding({ id: "c", severity: "high", host: "shop.example.com" });
  const fourth = pentestFinding({ id: "d", severity: "medium", host: "api.example.com", runId: OTHER_RUN, foundAt: "2026-12-22T09:00:00.000Z" });
  const fifth = pentestFinding({ id: "e", severity: "high", host: "shop.example.com" });
  const list: InboxFinding[] = [first, second, third, fourth, fifth];

  test("by project: each project and each pentest, the worst first, the most severe finding first inside", () => {
    const groups = groupFindings(list, "project");
    expect(groups.map((group) => group.label)).toEqual(["admin", "Staging shop", "shop"]);
    expect(groups[1]!.rows.map((row) => row.id)).toEqual(["c", "e", "d"]);
    expect(groups[1]!.pentest).toBe(true);
    expect(groups[0]!.pentest).toBe(false);
  });

  test("by severity: one group per severity, the key is the severity", () => {
    expect(groupFindings(list, "severity").map((group) => [group.key, group.rows.length])).toEqual([["critical", 1], ["high", 2], ["medium", 1], ["low", 1]]);
    expect(groupInfoOf(second, "severity")).toMatchObject({ key: "critical", label: "Critical" });
  });

  test("by host: each host a pentest found something on, and the source code apart", () => {
    const groups = groupFindings(list, "host");
    expect(groups.map((group) => group.label)).toEqual(["Source code", "shop.example.com", "api.example.com"]);
    expect(groups.map((group) => group.pentest)).toEqual([false, true, true]);
    expect(groups.find((group) => group.label === "shop.example.com")!.rows.map((row) => row.id)).toEqual(["c", "e"]);
  });

  test("by run: each scan and each pentest run, the newest first", () => {
    const groups = groupFindings(list, "run");
    expect(groups.map((group) => group.key)).toEqual([
      `run:${fourth.engagementId}:${OTHER_RUN}`,
      `run:${third.engagementId}:${third.runId}`,
      `scan:${OTHER_SCAN}`,
      `scan:${SCAN_ID}`,
    ]);
    expect(groups.every((group) => group.at)).toBe(true);
  });

  test("every group counts its findings by severity, and the counters add up to the rows", () => {
    for (const by of ["project", "severity", "run", "host"] as const) {
      for (const group of groupFindings(list, by)) {
        const total = Object.values(group.counts).reduce((sum, count) => sum + count, 0);
        expect(total).toBe(group.rows.length);
      }
    }
    expect(groupFindings(list, "host").find((group) => group.label === "shop.example.com")!.counts).toEqual({ critical: 0, high: 2, medium: 0, low: 0 });
  });

  test("an empty list has no groups", () => {
    expect(groupFindings([], "host")).toEqual([]);
  });

  test("a run is titled with when it was made", () => {
    const [run] = groupFindings([third], "run");
    expect(groupTitle(run!, "run", (iso) => `at ${iso}`)).toBe(`Staging shop · at ${third.foundAt}`);
    expect(groupTitle(run!, "project", (iso) => `at ${iso}`)).toBe("Staging shop");
  });

  test("a code finding's moment comes from its scan id, a pentest finding's from its record", () => {
    expect(foundAtOf(first)).toBe(new Date(1766400000000).toISOString());
    expect(foundAtOf(third)).toBe(third.foundAt);
    expect(foundAtOf(codeFinding({ scanId: "nonsense" }))).toBeUndefined();
    expect(foundAtOf(pentestFinding({ foundAt: "not a date" }))).toBeUndefined();
  });

  test("a group that has no moment sorts after the ones that have", () => {
    const undated = codeFinding({ id: "z", scanId: "nonsense", key: "nonsense:z" });
    expect(groupFindings([undated, third], "run").map((group) => group.key)).toEqual([`run:${third.engagementId}:${third.runId}`, "scan:nonsense"]);
  });
});

describe("the ways to group", () => {
  const one = [codeFinding({ id: "a" }), codeFinding({ id: "b", severity: "low" })];
  const many = [
    codeFinding({ id: "a" }),
    codeFinding({ id: "b", scanId: OTHER_SCAN, key: `${OTHER_SCAN}:b`, project: "admin", root: "/home/ana/projects/admin" }),
    pentestFinding({ id: "c", host: "shop.example.com" }),
    pentestFinding({ id: "d", host: "api.example.com" }),
  ];

  test("a grouping that would put every finding in one group is not offered, the page's own always is", () => {
    expect(groupChoices(one, "severity")).toEqual(["severity"]);
    expect(groupChoices(one, "project")).toEqual(["project", "severity"]);
    expect(groupChoices(many, "project")).toEqual(["project", "severity", "run", "host"]);
  });

  test("the host is offered only when the list has a host to tell apart", () => {
    expect(groupChoices(many.slice(0, 2), "project")).toEqual(["project", "severity", "run"]);
  });

  test("an asked-for grouping that is not offered gives way to the page's own", () => {
    expect(resolveGroupBy("host", ["project", "severity"], "project")).toBe("project");
    expect(resolveGroupBy("run", ["project", "severity", "run"], "project")).toBe("run");
    expect(resolveGroupBy("sideways", ["project", "severity"], "severity")).toBe("severity");
  });
});

describe("the severity counters", () => {
  test("count each severity and leave out what is not one", () => {
    expect(severityCounts([{ severity: "high" }, { severity: "high" }, { severity: "low" }, { severity: "info" }])).toEqual({ critical: 0, high: 2, medium: 0, low: 1 });
  });

  test("are said in full for a screen reader", () => {
    expect(countsLabel({ critical: 1, high: 0, medium: 3, low: 0 })).toBe("1 critical, 0 high, 3 medium, 0 low");
  });
});
