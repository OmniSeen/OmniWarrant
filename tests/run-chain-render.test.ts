import { expect, test } from "bun:test";
import { ReactFlowProvider } from "@xyflow/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ChainGraph, { CardNode, DrawerView, Legend } from "../web/src/pages/pentests/ChainGraph";
import { cardOf, describeNode, groupCard, lineageChain, lineageOf, viewCounts, wholeChain } from "../web/src/pages/pentests/run-chain";
import { exp, graph } from "./run-chain-fixture";

/**
 * What the Chain view puts on the screen, rendered to markup: the bar, the legend and the drawer. The canvas itself is drawn by the
 * browser (react-flow measures it), so the cards are rendered one by one here. The text is the point: what each part says, and
 * what none of them ever says.
 */

const noop = () => {};
const chain = (props: { lineage?: string; live?: boolean } = {}) => renderToStaticMarkup(createElement(ChainGraph, {
  graph, live: props.live ?? true, lineage: props.lineage ?? "", onLineage: noop, lead: createElement("span", { className: "lead" }, "SWITCH"), pentestId: "pen", runId: "run",
}));
const SECRETS = ["SECRET-FOCUS", "PLANTED-PASSWORD", "PLANTED-TOKEN", "lease_until", "token=abc123"];

test("the whole chain has the switch, the headline, a search and a legend of what the run has", () => {
  const html = chain();
  expect(html).toContain("SWITCH");
  expect(html).toContain("5 assignments");
  expect(html).toContain("3 findings");
  expect(html).toContain('aria-label="Find a node"');
  // The legend names each kind the run has and each relation it drew, with what they mean, and nothing the run has none of.
  for (const word of ["Assignment", "Note", "Finding", "Attack chain", "Step", "Suspect", "Route", "Target"]) expect(html, word).toContain(word);
  for (const word of ["produced", "unlocks", "holds", "leaked", "has"]) expect(html, word).toContain(word);
  expect(html).not.toContain("aims at"); // no assignment aims at a route in this run
  expect(html).toContain("Notes grouped"); // one assignment has more notes than a card shows
  expect(html).not.toContain("Show the whole chain");
  for (const secret of SECRETS) expect(html, secret).not.toContain(secret);
});

test("a lineage opens on its node, with its drawer, and a way back to the whole chain", () => {
  const html = chain({ lineage: "F001" });
  expect(html).toContain("Lineage of");
  expect(html).toContain("Any user can read any order");
  expect(html).toContain("Show the whole chain");
  // The drawer is open on the finding: what it says, the link to its own page, and what it comes from. It does not offer its own lineage again.
  expect(html).toContain("Where it stands");
  expect(html).toContain("Validated · Proven");
  expect(html).toContain('href="#/pentests/pen/runs/run/findings/pen%3Arun%3AF001"');
  expect(html).toContain("Comes from");
  expect(html).not.toContain("View lineage");
  // The picture is the lineage: the legend and the headline name only what it draws.
  expect(html).toContain("1 assignment · 1 finding");
  expect(html).not.toContain("Attack chain");
  for (const secret of SECRETS) expect(html, secret).not.toContain(secret);
});

test("a lineage that is not on the graph says so and offers the whole chain, and draws nothing else", () => {
  const html = chain({ lineage: "F404" });
  expect(html).toContain("That finding is not on this run&#x27;s graph");
  expect(html).toContain("Show the whole chain");
  expect(html).not.toContain("rc-legend");
  expect(html).not.toContain("rc-drawer");
});

test("a run that ended says an assignment left claimed did not finish, and a live one says it is running", () => {
  expect(renderToStaticMarkup(createElement(DrawerView, {
    drawer: describeNode(exp, "intent:chaining", { live: false })!, inLineage: false, onPick: noop, onLineage: noop, onClose: noop,
  }))).toContain("Stopped before finishing");
  expect(renderToStaticMarkup(createElement(DrawerView, {
    drawer: describeNode(exp, "intent:chaining", { live: true })!, inLineage: false, onPick: noop, onLineage: noop, onClose: noop,
  }))).toContain("Running");
});

test("the drawer offers a node's lineage, except for the target, and a finding's page only where both ids are known", () => {
  const drawer = (id: string, props: { pentestId?: string; runId?: string; inLineage?: boolean } = {}) => renderToStaticMarkup(createElement(DrawerView, {
    drawer: describeNode(exp, id)!, inLineage: props.inLineage ?? false, pentestId: props.pentestId, runId: props.runId, onPick: noop, onLineage: noop, onClose: noop,
  }));
  expect(drawer("finding:F001", { pentestId: "pen", runId: "run" })).toContain("View lineage");
  expect(drawer("finding:F001", { pentestId: "pen", runId: "run" })).toContain("Open the finding");
  expect(drawer("finding:F001")).not.toContain("Open the finding"); // no run to name
  expect(drawer("finding:c1", { pentestId: "pen", runId: "run" })).not.toContain("Open the finding"); // never numbered by the report
  expect(drawer("fact:ac:pos")).toContain("View lineage");
  expect(drawer("goal:target")).not.toContain("View lineage");
  // What a node comes from and leads to are buttons that select that node.
  const html = drawer("finding:c1");
  expect(html).toContain("Comes from");
  expect(html).toContain("Leads to");
  expect(html).toContain("unlocks");
  expect(html).toContain('class="rc-link"');
});

test("a card says its kind, what it is and where it stands, with the whole text for a tooltip", () => {
  const render = (id: string) => renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(CardNode, {
    id, data: { card: cardOf(exp, id, true)! }, type: "card", selected: false, dragging: false, draggable: false, selectable: true, deletable: false,
    isConnectable: false, zIndex: 0, positionAbsoluteX: 0, positionAbsoluteY: 0,
  } as never)));
  const finding = render("finding:F001");
  expect(finding).toContain("rc-card k-finding");
  expect(finding).toContain("sev-high");
  expect(finding).toContain("Any user can read any order");
  expect(finding).toContain("High · Validated · Proven");
  const read = render("fact:ac:pos");
  expect(read).toContain("GET /api/orders/{id}");
  expect(read).toContain("as an ordinary user · 200 · Positive");
  expect(read).toContain("title=\"GET app.example.com/api/orders/{id} as anonymous -&gt; 403: positive\"");
  const group = groupCard(exp, wholeChain(exp).groups[0]!);
  const folded = renderToStaticMarkup(createElement(ReactFlowProvider, null, createElement(CardNode, { id: group.id, data: { card: group }, type: "card" } as never)));
  expect(folded).toContain("9 notes");
  expect(folded).toContain("8 negative · 1 left untested");
  expect(folded).toContain("k-group");
});

test("the legend counts what the picture draws and names no kind or relation it has none of", () => {
  const whole = wholeChain(exp);
  const html = renderToStaticMarkup(createElement(Legend, { counts: viewCounts(exp, whole), relations: [...new Set(whole.edges.map((edge) => edge.kind))], grouped: false }));
  expect(html).toContain("Assignment");
  expect(html).not.toContain("Notes grouped");
  // The plain notes behind a closed card are still notes of the run: sixteen of them, drawn or not.
  expect(viewCounts(exp, whole).fact).toBe(16);
  expect(html).toContain('Note<span class="rc-legend-count">16</span>');
  // A lineage draws only its own: the target, a route, an assignment and a finding, joined by three relations.
  const lineage = lineageChain(exp, lineageOf(exp, "finding:F001"));
  const alone = renderToStaticMarkup(createElement(Legend, { counts: viewCounts(exp, lineage), relations: [...new Set(lineage.edges.map((edge) => edge.kind))], grouped: false }));
  for (const word of ["Target", "Route", "Assignment", "Finding", "holds", "produced", "has"]) expect(alone, word).toContain(word);
  for (const word of ["Note", "Suspect", "Attack chain", "Step", "unlocks", "leaked"]) expect(alone, word).not.toContain(word);
});
