import { expect, test } from "bun:test";
import example from "../../src/harnesses/pentest/engine/tests/observations_example.json";
import {
  IDENTITIES, coverageLines, coverageSentence, hasScope, identityWords, itemCoverageLines, noFindingsLine, notTestedPhrase,
  observationsByRoute, readObserved, routeLines, routeTag, routesTestedAsOne, runCoverageNote, testedAs, type Observed,
} from "../../src/shared/observations";

/**
 * What a "nothing found" covers, worded for the dashboard. The engine writes the summary and the notes (ph4/observations.py);
 * these tests read the same example the engine's tests produce, so a field renamed on one side shows here.
 */

const none = readObserved(undefined);
const anonymousOnly: Observed = readObserved({
  observations: 3, routes: 2, actors: ["anonymous"], methods: ["GET"], outcomes: { negative: 3, positive: 0, inconclusive: 0 },
  not_tested: ["second_user", "POST"], not_tested_declared: true,
});

test("the summary the engine writes is read field for field", () => {
  expect(readObserved(example.summary)).toEqual({
    observations: 4, routes: 2, actors: ["anonymous", "user"], methods: ["GET", "POST"], outcomes: { negative: 2, positive: 1, inconclusive: 1 },
    notTested: ["second_user", "POST", "file upload routes"], notTestedDeclared: true, cutShort: "time budget reached",
  });
});

test("a summary that is missing, damaged or from an older run reads as no note at all, never as a claim", () => {
  const empty = { observations: 0, routes: 0, actors: [], methods: [], outcomes: { negative: 0, positive: 0, inconclusive: 0 }, notTested: [], notTestedDeclared: false };
  for (const value of [undefined, null, "clean", 7, [], {}, { observations: "many" }, { observations: -3, actors: "anonymous", outcomes: 4 }, { observations: 2.5 }]) {
    expect(readObserved(value)).toEqual(empty);
    expect(hasScope(readObserved(value))).toBe(false);
  }
  // Only words are kept from a list; the identities come out in the order the engine lists them.
  const read = readObserved({ observations: 1, actors: ["privileged", 5, "anonymous", "", "anonymous"], not_tested: [null, "x", " "], cut_short: "  " });
  expect(read).toMatchObject({ actors: ["anonymous", "privileged"], notTested: ["x"] });
  expect(read.cutShort).toBeUndefined();
  expect(hasScope(readObserved({ observations: 1 }))).toBe(true);
});

test("who a result was tested as is said in words", () => {
  expect(testedAs([])).toBe("");
  expect(testedAs(["anonymous"])).toBe("tested as anonymous only");
  expect(testedAs(["user"])).toBe("tested as an ordinary user only");
  expect(testedAs(["anonymous", "user"])).toBe("tested as anonymous and an ordinary user");
  expect(testedAs(["anonymous", "user", "privileged"])).toBe("tested as anonymous, an ordinary user and an administrator");
  expect(testedAs(["a_new_kind"])).toBe("tested as a new kind only"); // a name this file does not know is shown as written
  expect(IDENTITIES.map(identityWords)).toEqual(["anonymous", "an ordinary user", "a second user", "an administrator", "another identity"]);
  // The identities a note can name are the engine's: the same list, read from the file the engine's tests read.
  expect(IDENTITIES.map((name): string => name)).toEqual(example.identities);
});

test("what was not tested is named, with the rest counted", () => {
  expect(notTestedPhrase([])).toBe("");
  expect(notTestedPhrase(["second_user", "POST"])).toBe("not tested: a second user, POST");
  // Only an item that is an identity's name is worded: any other phrase, a route with an underscore included, is shown as written.
  expect(notTestedPhrase(["second_user on /api/orders/{id}", "/api/user_settings"])).toBe("not tested: second_user on /api/orders/{id}, /api/user_settings");
  expect(notTestedPhrase(["a", "b", "c", "d"], 2)).toBe("not tested: a, b and 2 more");
});

test("a result with no finding always says what it covers, or that nobody said", () => {
  expect(noFindingsLine(anonymousOnly)).toBe("No findings · tested as anonymous only");
  expect(noFindingsLine(none)).toBe("No findings · scope not recorded");
  expect(noFindingsLine({ ...anonymousOnly, cutShort: "time budget reached" })).toBe("No findings · tested as anonymous only · cut short: time budget reached");
  expect(noFindingsLine({ ...none, cutShort: "spend cap reached" })).toBe("No findings · scope not recorded · cut short: spend cap reached");
  // Whatever it is given, the headline is never a bare "No findings".
  for (const value of [undefined, {}, anonymousOnly, readObserved(example.summary)]) expect(noFindingsLine(readObserved(value))).not.toBe("No findings");
});

test("the lines under a work item say what was left untested, and when the tester did not say", () => {
  expect(coverageLines(anonymousOnly)).toEqual(["Not tested: a second user, POST"]);
  expect(coverageLines(anonymousOnly, { withTested: true })).toEqual(["Tested as anonymous only (GET)", "Not tested: a second user, POST"]);
  const silent = { ...anonymousOnly, notTested: [], notTestedDeclared: false };
  expect(coverageLines(silent)).toEqual(["The tester did not say what it left untested"]);
  expect(coverageLines({ ...silent, notTestedDeclared: true })).toEqual([]); // it said there was nothing left
  expect(coverageLines(none)).toEqual([]);
  expect(coverageLines(none, { withTested: true })).toEqual(["The tester did not record what it tested"]);
});

test("each way a work item ends has its own lines", () => {
  expect(itemCoverageLines("clean", anonymousOnly)).toEqual(["Not tested: a second user, POST"]); // its headline already says who
  expect(itemCoverageLines("found", anonymousOnly)).toEqual(["Tested as anonymous only (GET)", "Not tested: a second user, POST"]);
  expect(itemCoverageLines("blocked", none)).toEqual(["The tester did not record what it tested"]);
  for (const status of ["open", "claimed", "unknown"]) expect(itemCoverageLines(status, anonymousOnly)).toEqual([]);
});

test("a trace or a tooltip gets one sentence", () => {
  expect(coverageSentence(anonymousOnly)).toBe("Tested as anonymous only · not tested: a second user, POST");
  expect(coverageSentence(none)).toBe("Scope not recorded");
  expect(coverageSentence(readObserved(example.summary))).toBe("Tested as anonymous and an ordinary user · not tested: a second user, POST, file upload routes · cut short: time budget reached");
});

test("the run's overview says who the whole run was tested as, and how many assignments kept no note", () => {
  expect(runCoverageNote([])).toBe("");
  expect(runCoverageNote([none, none])).toBe("scope not recorded");
  expect(runCoverageNote([anonymousOnly, anonymousOnly])).toBe("tested as anonymous only");
  expect(runCoverageNote([anonymousOnly, readObserved(example.summary), none])).toBe("tested as anonymous and an ordinary user · 1 of 3 assignments recorded nothing");
});

// --- the notes on each route ---------------------------------------------------------------------------------------------

const factNodes = example.facts.map((data) => ({ kind: "fact", data: data as Record<string, unknown> }));

test("the notes of a run are summed up route by route", () => {
  const routes = observationsByRoute(factNodes);
  expect([...routes.keys()]).toEqual(["/api/admin", "/api/orders/{id}"]);
  expect(routes.get("/api/admin")).toEqual({ actors: ["anonymous"], methods: ["GET"], notTested: ["second_user", "POST"], notes: 1 });
  expect(routes.get("/api/orders/{id}")).toEqual({ actors: ["anonymous", "user"], methods: ["GET", "POST"], notTested: ["second_user"], notes: 3 });
});

test("only notes count: other nodes, the closing list and damaged facts are left out", () => {
  const routes = observationsByRoute([
    { kind: "asset", data: { record: "observation", path: "/api/x", actor: "user" } },
    { kind: "fact", data: { record: "not_tested", items: ["x"] } },
    { kind: "fact", data: { record: "observation", actor: "user" } },
    { kind: "fact", data: { record: "observation", path: 5, actor: "user" } },
    { kind: "fact", data: { record: "observation", path: "/api/y", actor: 7, method: null, untested: "all" } },
  ]);
  expect([...routes.keys()]).toEqual(["/api/y"]);
  expect(routes.get("/api/y")).toEqual({ actors: [], methods: [], notTested: [], notes: 1 });
  // A note that names no identity claims nothing about who the route was tested as: no tag, no sentence.
  expect(routeTag(routes.get("/api/y")!)).toBe("");
  expect(routeLines(routes.get("/api/y")!)).toEqual([]);
  expect(observationsByRoute([]).size).toBe(0);
});

test("a route says who it was tested as, and which routes were only ever tested as one identity", () => {
  const routes = observationsByRoute(factNodes);
  const admin = routes.get("/api/admin")!;
  expect(routeTag(admin)).toBe("as anonymous only");
  expect(routeLines(admin)).toEqual(["tested as anonymous only (GET)", "not tested: a second user, POST"]);
  const orders = routes.get("/api/orders/{id}")!;
  expect(routeTag(orders)).toBe("as 2 identities");
  expect(routeLines(orders)).toEqual(["tested as anonymous and an ordinary user (GET, POST)", "not tested: a second user"]);
  expect(routesTestedAsOne(routes.values())).toBe(1);
  expect(routesTestedAsOne([])).toBe(0);
});
