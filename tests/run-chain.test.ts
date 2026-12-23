import { expect, test } from "bun:test";
import { STOP_EXPLANATIONS } from "../src/shared/stop-cause";
import type { PentestEvent } from "../src/shared/pentest";
import { hashParts } from "../web/src/url-state";
import { graphFromEvents } from "../web/src/pages/pentests/RunGraph";
import { lineageHash } from "../web/src/pages/pentests/routes";
import {
  NOTE_GROUP_OVER, assignmentState, cardOf, chainHeadline, describeNode, exploration, groupCard, groupHiding, kindCounts, layerLayout, lineageChain, lineageOf,
  resolveNode, searchNodes, wholeChain,
} from "../web/src/pages/pentests/run-chain";
import { edge, exp, node, note } from "./run-chain-fixture";

/**
 * The Chain view of the run's graph: what it draws from the engine's graph events, in which columns, what each card and the
 * drawer say, and what they never say. The graph is the one of run-chain-fixture.ts.
 */

const ids = (set: Iterable<string>) => [...set].sort();

test("every arrow leaves what came first, so the chain reads from the target to what was found", () => {
  const relation = (source: string, target: string, kind: string) => exp.edges.find((item) => item.source === source && item.target === target && item.kind === kind);
  expect(relation("goal:target", "intent:access-control", "has")).toMatchObject({ from: "goal:target", to: "intent:access-control" });
  expect(relation("finding:F001", "route:/api/orders/{id}", "on")).toMatchObject({ from: "route:/api/orders/{id}", to: "finding:F001" });
  expect(relation("fact:ac:pos", "intent:access-control", "derived_from")).toMatchObject({ from: "intent:access-control", to: "fact:ac:pos" });
  expect(relation("finding:F001", "intent:access-control", "derived_from")).toMatchObject({ from: "intent:access-control", to: "finding:F001" });
  expect(relation("finding:c1", "step:c1:1", "unlocks")).toMatchObject({ from: "finding:c1", to: "step:c1:1" });
  expect(relation("fact:chaining:key", "step:c1:1", "derived_from")).toMatchObject({ from: "step:c1:1", to: "fact:chaining:key" });
  expect(relation("suspect:s1", "finding:c1", "leaked_by")).toMatchObject({ from: "finding:c1", to: "suspect:s1" });
});

test("a node or relation the chain does not know, a dangling edge, a loop and a repeat are left out", () => {
  const messy = exploration({
    nodes: [
      { id: "a", kind: "intent", label: "a", data: {} }, { id: "b", kind: "fact", label: "b", data: {} }, { id: "x", kind: "dream", label: "x", data: {} },
    ],
    edges: [
      { source: "b", target: "a", kind: "derived_from" }, { source: "b", target: "a", kind: "derived_from" }, // the same relation twice
      { source: "a", target: "x", kind: "has" }, // a node the chain does not know
      { source: "a", target: "missing", kind: "has" }, // a node the graph does not hold
      { source: "a", target: "b", kind: "mentions" }, // a relation the engine does not write
      { source: "a", target: "a", kind: "has" }, // a loop
    ],
  });
  expect([...messy.nodes.keys()]).toEqual(["a", "b"]);
  expect(messy.edges.map((item) => `${item.from}>${item.to}:${item.kind}`)).toEqual(["a>b:derived_from"]);
});

test("the lineage of a finding is where it came from and what came out of it, and nothing else", () => {
  expect(ids(lineageOf(exp, "finding:F001"))).toEqual(ids(["finding:F001", "route:/api/orders/{id}", "intent:access-control", "goal:target"]));
  // A finding that a chain rests on brings the steps it unlocked, what else they rest on, and the chain and assignment they belong to.
  const chained = lineageOf(exp, "finding:c1");
  for (const id of ["goal:target", "route:/static/app.js", "step:c1:1", "step:c1:2", "chain:c1", "intent:chaining", "finding:c2", "route:/api/admin", "fact:chaining:key", "fact:ac:tied", "suspect:s1"]) {
    expect(chained.has(id), id).toBe(true);
  }
  for (const id of ["finding:F001", "intent:injection", "fact:inj:1", "fact:ac:n1", "route:/api/orders/{id}"]) expect(chained.has(id), id).toBe(false);
});

test("a lineage ends where it began when the relations go round, and a node that is not there has none", () => {
  const loop = exploration({
    nodes: [{ id: "a", kind: "step", label: "a", data: {} }, { id: "b", kind: "step", label: "b", data: {} }, { id: "c", kind: "step", label: "c", data: {} }],
    edges: [{ source: "a", target: "b", kind: "unlocks" }, { source: "b", target: "c", kind: "unlocks" }, { source: "c", target: "a", kind: "unlocks" }],
  });
  expect(ids(lineageOf(loop, "b"))).toEqual(["a", "b", "c"]);
  expect([...lineageOf(exp, "finding:nope")]).toEqual([]);
});

test("a finding is found by its node id or the id the report gives it, and by nothing a person could write", () => {
  expect(resolveNode(exp, "finding:F001")).toBe("finding:F001");
  expect(resolveNode(exp, "F001")).toBe("finding:F001");
  expect(resolveNode(exp, "F002")).toBeUndefined();
  expect(resolveNode(exp, "Any user can read any order")).toBeUndefined(); // a title is not a reference
  expect(resolveNode(exp, "")).toBeUndefined();
});

test("a report id that two findings of the graph carry names neither of them", () => {
  const twice = exploration({
    nodes: [
      { id: "finding:c1", kind: "finding", label: "one", data: { report_id: "F001" } },
      { id: "finding:c2", kind: "finding", label: "two", data: { report_id: "F001" } },
      { id: "finding:c3", kind: "finding", label: "three", data: { report_id: "F002" } },
    ],
    edges: [],
  });
  expect(resolveNode(twice, "F001")).toBeUndefined();
  expect(resolveNode(twice, "F002")).toBe("finding:c3");
  expect(resolveNode(twice, "finding:c1")).toBe("finding:c1"); // a node id is never ambiguous
});

test("a lineage drawn alone holds its nodes and the relations among them", () => {
  const view = lineageChain(exp, lineageOf(exp, "finding:F001"));
  expect(ids(view.nodes)).toEqual(ids(["finding:F001", "route:/api/orders/{id}", "intent:access-control", "goal:target"]));
  expect(view.edges.map((item) => `${item.from}>${item.to}:${item.kind}`).sort()).toEqual([
    "goal:target>intent:access-control:has", "goal:target>route:/api/orders/{id}:has", "intent:access-control>finding:F001:derived_from", "route:/api/orders/{id}>finding:F001:on",
  ]);
  expect(view.groups).toEqual([]);
});

test("many plain notes of one assignment sit behind one card, and the notes that matter never do", () => {
  const view = wholeChain(exp);
  const [group] = view.groups;
  expect(view.groups).toHaveLength(1);
  expect(group).toMatchObject({ id: "group:intent:access-control", intent: "intent:access-control", open: false, negative: 8, inconclusive: 0, declared: 1 });
  expect(group!.notes).toHaveLength(9);
  expect(group!.notes.length).toBeGreaterThan(NOTE_GROUP_OVER);
  // The plain ones are behind the card; the positive one, the one a step rests on and the other assignment's three are not.
  for (const id of group!.notes) expect(view.nodes.includes(id), id).toBe(false);
  for (const id of ["fact:ac:pos", "fact:ac:tied", "fact:inj:1", "fact:inj:2", "fact:inj:3", "group:intent:access-control"]) expect(view.nodes.includes(id), id).toBe(true);
  expect(view.edges.map((item) => item.id)).toContain("intent:access-control>group:intent:access-control>derived_from");
});

test("opening a card shows its notes, and a note behind a closed card says which card to open", () => {
  const closed = wholeChain(exp);
  expect(groupHiding(exp, closed, "fact:ac:n3")?.id).toBe("group:intent:access-control");
  expect(groupHiding(exp, closed, "fact:ac:pos")).toBeUndefined(); // already shown
  expect(groupHiding(exp, closed, "finding:F001")).toBeUndefined(); // not a note
  const open = wholeChain(exp, new Set(["group:intent:access-control"]));
  expect(open.groups[0]!.open).toBe(true);
  for (const id of open.groups[0]!.notes) expect(open.nodes.includes(id), id).toBe(true);
  expect(groupHiding(exp, open, "fact:ac:n3")).toBeUndefined();
});

test("only the routes a shown finding is on are drawn, with the target joined to them", () => {
  const view = wholeChain(exp);
  const routes = view.nodes.filter((id) => id.startsWith("route:"));
  expect(ids(routes)).toEqual(ids(["route:/static/app.js", "route:/api/admin", "route:/api/orders/{id}"])); // /api/health has no finding
  expect(view.edges.map((item) => item.id)).toContain("goal:target>route:/api/orders/{id}>has");
  expect(view.edges.every((item) => view.nodes.includes(item.from) && view.nodes.includes(item.to))).toBe(true);
});

test("every arrow goes to a later column, and the same graph is always laid out the same way", () => {
  for (const view of [wholeChain(exp), wholeChain(exp, new Set(["group:intent:access-control"])), lineageChain(exp, lineageOf(exp, "finding:c1"))]) {
    const placed = layerLayout(view.nodes, view.edges);
    expect(placed.size).toBe(view.nodes.length);
    for (const item of view.edges) expect(placed.get(item.to)!.layer, item.id).toBeGreaterThan(placed.get(item.from)!.layer);
    const spots = [...placed.values()].map((place) => `${place.layer}/${place.row}`);
    expect(new Set(spots).size).toBe(spots.length); // no two cards in one place
    expect([...placed].map(([id, place]) => `${id}:${place.layer}/${place.row}`)).toEqual([...layerLayout(view.nodes, view.edges)].map(([id, place]) => `${id}:${place.layer}/${place.row}`));
  }
  const placed = layerLayout(wholeChain(exp).nodes, wholeChain(exp).edges);
  expect(placed.get("goal:target")!.layer).toBe(0);
  expect(placed.get("step:c1:2")!.layer).toBeGreaterThan(placed.get("step:c1:1")!.layer);
});

test("a column order cannot hang the layout: a cycle, a lone node, and a long run of nodes all get a place", () => {
  const cycle = layerLayout(["a", "b", "c"], [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }]);
  expect([...cycle.keys()]).toEqual(["a", "b", "c"]);
  expect(layerLayout(["solo"], []).get("solo")).toEqual({ layer: 0, row: 0, rows: 1 });
  const run = Array.from({ length: 5 }, (_, index) => `n${index}`);
  const line = layerLayout(run, run.slice(1).map((to, index) => ({ from: run[index]!, to })));
  expect(run.map((id) => line.get(id)!.layer)).toEqual([0, 1, 2, 3, 4]);
  // Edges to nodes that are not drawn are ignored.
  expect(layerLayout(["a"], [{ from: "a", to: "ghost" }, { from: "ghost", to: "a" }]).size).toBe(1);
  const many = Array.from({ length: 1500 }, (_, index) => `n${index}`);
  const wide = layerLayout(["root", ...many], many.map((to) => ({ from: "root", to })));
  expect(wide.size).toBe(1501);
  expect(wide.get("n1499")!.layer).toBe(1);
});

test("a card says what a node is in a few words, and nothing from its data that was not chosen", () => {
  const card = (id: string, live = true) => cardOf(exp, id, live)!;
  expect(card("finding:F001")).toMatchObject({ kicker: "Finding", title: "Any user can read any order", meta: "High · Validated · Proven" });
  expect(card("finding:c2").meta).toBe("High · Not yet verified");
  expect(card("intent:access-control")).toMatchObject({ kicker: "Assignment", title: "Access control", meta: "Done · 2 candidate findings · w2" });
  expect(card("intent:waiting").meta).toBe("Waiting for a worker");
  expect(card("intent:waiting", false).meta).toBe("Not started");
  expect(card("intent:blocked").meta).toBe("Blocked: Spend limit reached · w4");
  expect(card("fact:ac:pos")).toMatchObject({ kicker: "Note", title: "GET /api/orders/{id}", meta: "as an ordinary user · 200 · Positive" });
  expect(card("fact:ac:declared").meta).toBe("Left untested");
  expect(card("step:c1:2")).toMatchObject({ kicker: "Step 2", title: "open the admin api with a forged token" });
  expect(card("chain:c1").meta).toBe("In progress · 1/2 done");
  expect(card("suspect:s1")).toMatchObject({ kicker: "Suspect", meta: "Suspected" });
  expect(card("route:/api/orders/{id}").meta).toBe("5 probes");
  expect(card("route:/api/health").meta).toBe("never probed");
  expect(card("goal:target").kicker).toBe("Target");
  const closed = wholeChain(exp).groups[0]!;
  expect(groupCard(exp, closed)).toMatchObject({ kicker: "Notes", title: "9 notes", meta: "8 negative · 1 left untested" });
  expect(groupCard(exp, { ...closed, open: true }).tip).toContain("hide");
  const everything = JSON.stringify([...exp.nodes.keys()].map((id) => [cardOf(exp, id, true), describeNode(exp, id, { live: true })]));
  for (const secret of ["SECRET-FOCUS", "PLANTED-PASSWORD", "PLANTED-TOKEN", "lease_until", "token=abc123", "1798000000"]) expect(everything, secret).not.toContain(secret);
});

test("the drawer of an assignment says what it covered and why it stopped, in the words the Assignments tab uses", () => {
  const found = describeNode(exp, "intent:access-control", { live: false })!;
  expect(found.rows).toEqual([
    { label: "State", value: "Done · 2 candidate findings" }, { label: "Worker", value: "w2" }, { label: "Priority", value: "9" },
    { label: "Family", value: "access control" }, { label: "Candidate findings", value: "2" }, { label: "Commands", value: "14" },
  ]);
  expect(found.lines).toEqual(["Tested as anonymous only (GET)", "Not tested: a second user"]);
  expect(describeNode(exp, "intent:injection")!.lines[0]).toBe("No findings · tested as anonymous only");
  const blocked = describeNode(exp, "intent:blocked")!;
  expect(blocked.rows[0]).toEqual({ label: "State", value: "Blocked: Spend limit reached" });
  // It kept no note, and the drawer says so before it says why it stopped.
  expect(blocked.lines).toEqual(["The tester did not record what it tested", STOP_EXPLANATIONS.spend_cap]);
  expect(assignmentState({ status: "claimed" }, true)).toBe("Running");
  expect(assignmentState({ status: "claimed" }, false)).toBe("Stopped before finishing");
});

test("the drawer of a finding, a note and a step says what the run recorded about it", () => {
  const finding = describeNode(exp, "finding:F001")!;
  expect(finding).toMatchObject({ kindWord: "Finding", title: "Any user can read any order", reportId: "F001" });
  expect(finding.rows).toEqual([
    { label: "Severity", value: "High" }, { label: "Where it stands", value: "Validated · Proven" }, { label: "Proof of concept", value: "Proven" },
    { label: "Class", value: "idor" }, { label: "Report id", value: "F001" },
  ]);
  const read = describeNode(exp, "fact:ac:pos")!;
  expect(read.title).toBe("GET app.example.com/api/orders/{id} as anonymous -> 403: positive");
  expect(read.rows).toContainEqual({ label: "Request", value: "GET app.example.com/api/orders/{id}" });
  expect(read.rows).toContainEqual({ label: "Sent as", value: "an ordinary user" });
  expect(describeNode(exp, "fact:ac:declared")!.lines).toEqual(["Not tested: file uploads"]);
  const step = describeNode(exp, "step:c1:2")!;
  expect(step.kindWord).toBe("Step 2");
  expect(step.rows).toContainEqual({ label: "State", value: "Locked: waiting for admin api reachable with a forged role" });
  expect(describeNode(exp, "route:/api/admin")!.reportId).toBe("");
  expect(describeNode(exp, "nothing")).toBeUndefined();
});

test("the drawer lists what a node comes from and what came out of it, a few at a time", () => {
  const finding = describeNode(exp, "finding:F001")!;
  expect(finding.comes.map((item) => `${item.kindWord} ${item.label}: ${item.word}`)).toEqual(["Route /api/orders/{id}: holds", "Assignment Access control: produced"]);
  expect(finding.leads).toEqual([]);
  const first = describeNode(exp, "finding:c1")!;
  expect(first.leads.map((item) => `${item.kindWord}: ${item.word}`)).toEqual(["Suspect: leaked", "Step: unlocks"]);
  const assignment = describeNode(exp, "intent:access-control")!;
  expect(assignment.leads).toHaveLength(10);
  expect(assignment.moreLeads).toBe(2); // eleven notes and the finding it reported, ten of them listed
  expect(assignment.comes.map((item) => item.word)).toEqual(["has"]);
});

test("a node is found by what it says, its kind, or the id the report gave it, best match first", () => {
  expect(searchNodes(exp, "F001")[0]).toMatchObject({ id: "finding:F001", kindWord: "Finding" });
  expect(searchNodes(exp, "  ANY USER ")[0]?.id).toBe("finding:F001"); // case and spaces do not matter
  expect(searchNodes(exp, "/api/orders/{id}").map((hit) => hit.id)).toContain("route:/api/orders/{id}");
  // A note behind a closed card is found too: the card is opened for it.
  expect(searchNodes(exp, "/api/item3")[0]).toMatchObject({ id: "fact:ac:n3", kindWord: "Note" });
  expect(searchNodes(exp, "suspect").map((hit) => hit.id)).toEqual(["suspect:s1"]);
  expect(searchNodes(exp, "note", 3)).toHaveLength(3);
  expect(searchNodes(exp, "")).toEqual([]);
  expect(searchNodes(exp, "zzzz")).toEqual([]);
  // An exact match comes before one that only starts with the words.
  const hits = searchNodes(exp, "injection").map((hit) => hit.id);
  expect(hits[0]).toBe("intent:injection");
});

test("the headline counts what the run has, and leaves out what it has none of", () => {
  const counts = kindCounts(exp);
  expect(counts).toMatchObject({ goal: 1, intent: 5, finding: 3, chain: 1, step: 2, suspect: 1 });
  expect(chainHeadline(counts)).toBe(`5 assignments · ${counts.fact} notes · 1 suspect · 3 findings · 1 attack chain`);
  expect(chainHeadline(kindCounts(exploration({ nodes: [], edges: [] })))).toBe("");
});

test("a finding's page opens the run's graph on its lineage, and the address carries nothing else", () => {
  const link = lineageHash("0b9a", "run 1", "F001");
  expect(link).toBe("#/pentests/0b9a/runs/run%201/graph?view=chain&lineage=F001");
  const { path, params } = hashParts(link);
  expect(path).toBe("pentests/0b9a/runs/run%201/graph");
  expect(params.get("view")).toBe("chain");
  expect(params.get("lineage")).toBe("F001");
  // A node id with slashes and braces survives the address.
  expect(hashParts(lineageHash("e", "r", "route:/api/orders/{id}")).params.get("lineage")).toBe("route:/api/orders/{id}");
});

test("a big run stays readable: thousands of notes are a few cards, and the picture is made quickly", () => {
  const big: PentestEvent[] = [node("goal:target", "goal", "https://app.example.com/", {})];
  for (let a = 0; a < 30; a++) {
    big.push(node(`intent:a${a}`, "intent", `assignment ${a}`, { status: "clean" }), edge("goal:target", `intent:a${a}`, "has"));
    for (let n = 0; n < 120; n++) big.push(note(`fact:${a}:${n}`, `/api/r${n}`, n === 0 ? "positive" : "negative"), edge(`fact:${a}:${n}`, `intent:a${a}`, "derived_from"));
  }
  for (let f = 0; f < 25; f++) big.push(node(`finding:c${f}`, "finding", `finding ${f}`, { status: "validated", severity: "high" }), edge(`finding:c${f}`, `intent:a${f}`, "derived_from"));
  const started = performance.now();
  const run = exploration(graphFromEvents(big));
  const view = wholeChain(run);
  const placed = layerLayout(view.nodes, view.edges);
  const took = performance.now() - started;
  expect(run.nodes.size).toBe(1 + 30 + 30 * 120 + 25);
  // The target, 30 assignments, 25 findings and each assignment's one positive note, with one card for its 119 plain notes.
  expect(view.nodes.length).toBe(1 + 30 + 25 + 30 + 30);
  expect(view.groups).toHaveLength(30);
  expect(view.groups.every((group) => group.notes.length === 119)).toBe(true);
  expect(placed.size).toBe(view.nodes.length);
  expect(took).toBeLessThan(5000); // a loose bound: it fails on a method that grows with the square of the notes, not on a slow machine
  // Opening one card adds only its own notes.
  expect(wholeChain(run, new Set(["group:intent:a7"])).nodes.length).toBe(view.nodes.length + 119);
});
