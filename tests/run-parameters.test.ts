import { expect, test } from "bun:test";
import type { PentestEvent, PentestRunDetail } from "../src/shared/pentest";
import { parseMappingParameters, type PentestMappingParameters } from "../src/shared/mapping-parameters";
import { parametersView, runParameters } from "../web/src/pages/pentests/run-parameters";

/**
 * What the run page says about the parameter names mapping asked routes about. The page only reads. These tests hold the words to the
 * promise: mapping asked with a plain GET, the names are leads, and a run that did not ask says so and why.
 */

const SEARCH = { path: "/search", names: ["q", "debug"], effects: ["reflects the value", "status 200 to 500"] };
const parameters = (extra: Record<string, unknown> = {}): PentestMappingParameters => parseMappingParameters({
  routes: 7, tried: 1540, found: 3, hits: [SEARCH, { path: "/api/orders/lookup", names: ["code"], effects: ["status 400 to 200"] }], stack: ["nginx/1.18.0", "Ubuntu", "Express"], ...extra,
})!;
const event = (extra: Record<string, unknown> = {}): PentestEvent => ({ at: "2026-12-23T10:00:00.000Z", event: "parameters", ...SEARCH, ...extra });
const run = (events: PentestEvent[], report?: PentestRunDetail["report"]): Pick<PentestRunDetail, "events" | "report"> => ({ events, report });

test("a finished run's report is the record of its parameters; a live run reads its events", () => {
  const held = parameters();
  expect(runParameters(run([event()], { findings: [], unproven: [], rejected: [], parameters: held }))).toBe(held);
  const live = runParameters(run([event(), event({ path: "/api/items", names: ["admin"], effects: ["json keys change"] }), event({ path: "nope" })]));
  expect(live?.live).toBe(true);
  expect(live?.hits.map(hit => hit.path)).toEqual(["/search", "/api/items"]);
});

test("a run from before mapping asked about parameters shows nothing", () => {
  expect(runParameters(run([{ at: "2026-12-23T10:00:00.000Z", event: "phase", text: "testing" }], { findings: [], unproven: [], rejected: [] }))).toBeUndefined();
  expect(runParameters(run([]))).toBeUndefined();
});

test("the line says how many names held, on how many routes, and what was tried", () => {
  const view = parametersView(parameters());
  expect(view.label).toBe("Parameters discovered");
  expect(view.value).toBe("3 on 2 routes");
  expect(view.note).toBe("1,540 names tried on 7 routes.");
  expect(view.rows).toEqual([
    { path: "/search", names: "q (reflects the value), debug (status 200 to 500)" },
    { path: "/api/orders/lookup", names: "code (status 400 to 200)" },
  ]);
  expect(view.stack).toBe("nginx/1.18.0 · Ubuntu · Express");
});

test("one route and one name read as one, not as a plural", () => {
  const view = parametersView(parameters({ routes: 1, tried: 1, found: 1, hits: [{ path: "/a", names: ["code"], effects: ["status 400 to 200"] }], stack: [] }));
  expect(view.value).toBe("1 on 1 route");
  expect(view.note).toBe("1 name tried on 1 route.");
  expect(view.stack).toBe("");
});

test("a run that tried names and found none says it tried", () => {
  const view = parametersView(parameters({ found: 0, hits: [] }));
  expect(view.value).toBe("None found");
  expect(view.note).toBe("1,540 names tried on 7 routes. None changed an answer.");
  expect(view.rows).toEqual([]);
});

test("a run that asked no route says so, and a run that was not allowed to ask says why", () => {
  expect(parametersView(parameters({ routes: 0, tried: 0, found: 0, hits: [] })).value).toBe("None asked");
  expect(parametersView(parameters({ routes: 0, tried: 0, found: 0, hits: [] })).note).toBe("No route had answered a plain GET with something a parameter could change.");
  const skipped = parametersView(parameters({ routes: 0, tried: 0, found: 0, hits: [], skipped: "the owner turned scanners and fuzzers off for this test, so no parameter name was tried" }));
  expect(skipped.value).toBe("Not asked");
  expect(skipped.note).toBe("The owner turned scanners and fuzzers off for this test, so no parameter name was tried.");
  // Not asked is not "none found": a run that never asked has no result to show for it.
  expect(skipped.value).not.toBe("None found");
});

test("while the run works the line gives the routes so far and says mapping may still be asking", () => {
  const live = runParameters(run([event()]))!;
  const view = parametersView(live, true);
  expect(view.value).toBe("2 on 1 route so far");
  expect(view.note).toBe("Mapping may still be asking.");
  expect(parametersView(live, false).value).toBe("2 on 1 route");
  expect(parametersView(live, false).note).toBe("The count of names tried was not kept.");
  expect(parametersView({ ...live, found: 0, hits: [] }, true).note).toBe("Mapping has not asked a route yet.");
});
