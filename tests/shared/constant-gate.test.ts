import { expect, test } from "bun:test";
import example from "../../src/harnesses/pentest/engine/tests/constant_gate_example.json";
import { BASES, gateAnswer, gateLines, gateTag, gateTrace, gatedRoutes, readGate, type ConstantGate } from "../../src/shared/constant-gate";

/**
 * How a route that answers every different request the same way is worded for the dashboard. The engine writes the mark
 * (ph4/constant_gate.py); these tests read the same example file the engine's tests read, so a field or a word renamed on one
 * side shows here.
 */

const mark: ConstantGate = { status: 403, samples: 5, basis: "body", length: 9, host: "target:8080", worker: "w1" };

test("the mark the engine writes on a route is read field for field", () => {
  expect(readGate(example.mark)).toEqual(mark);
});

test("the three things an answer can be compared on are the engine's", () => {
  expect([...BASES] as string[]).toEqual(example.bases);
});

test("the answer is worded the way the engine words it, and says what it was compared on", () => {
  // A mark made from the status alone has no size: the engine knows none.
  for (const basis of BASES) expect(gateAnswer({ status: 403, ...(basis === "status" ? {} : { length: 9 }), basis })).toBe(example.words[basis]);
  expect(gateAnswer({ status: 403, length: 1, basis: "body" })).toBe("HTTP 403, 1 byte, the same body each time");
  expect(gateAnswer({ status: 302, basis: "status" })).toBe("HTTP 302, compared on the status code only");
  // The same body is only claimed for a mark that was made from the body.
  expect(gateAnswer({ status: 403, length: 9, basis: "size" })).not.toContain("the same body");
  expect(gateAnswer({ status: 403, basis: "status" })).not.toContain("the same body");
});

test("a mark that is missing, damaged or from an older run reads as no mark at all, never as a claim", () => {
  for (const value of [undefined, null, "constant", 7, [], {}, { status: 403 }, { samples: 5 }, { status: "403", samples: 5 }, { status: 403, samples: "5" },
    { status: 99, samples: 5 }, { status: 600, samples: 5 }, { status: 403.5, samples: 5 }, { status: 403, samples: 1 }, { status: 403, samples: 0 },
    { status: 403, samples: true }, { status: true, samples: 5 }, { status: -403, samples: 5 }]) {
    expect(readGate(value)).toBeUndefined();
  }
});

test("only what is a number or a plain word is kept from a mark, and an unknown basis is read as the weakest", () => {
  expect(readGate({ status: 403, samples: 5, basis: "something new", length: -3, host: "  ", worker: 4, extra: "x" }))
    .toEqual({ status: 403, samples: 5, basis: "status" });
  expect(readGate({ status: 302, samples: 8, basis: "size", length: 0, host: " app.example.com ", worker: " w2 " }))
    .toEqual({ status: 302, samples: 8, basis: "size", length: 0, host: "app.example.com", worker: "w2" });
});

test("a route is tagged with its status and described by what it answered", () => {
  expect(gateTag(mark)).toBe("constant 403");
  expect(gateLines(mark)).toEqual(["Constant gate: HTTP 403, 9 bytes, the same body each time", "5 different requests got the same answer (w1)"]);
  expect(gateLines({ status: 404, samples: 6, basis: "status" })).toEqual(["Constant gate: HTTP 404, compared on the status code only", "6 different requests got the same answer"]);
});

test("the graph's header counts the routes that carry a mark, and nothing else", () => {
  const nodes = [
    { kind: "asset", data: { asset: "route", constant_gate: example.mark } },
    { kind: "asset", data: { asset: "route", constant_gate: { status: 404, samples: 6, basis: "status" } } },
    { kind: "asset", data: { asset: "route" } },
    { kind: "asset", data: { asset: "route", constant_gate: null } },     // a mark that was lifted
    { kind: "asset", data: { asset: "route", constant_gate: "nope" } },
    { kind: "fact", data: { constant_gate: example.mark } },              // not a route
    { kind: "finding", data: { constant_gate: example.mark } },
  ];
  expect(gatedRoutes(nodes)).toBe(2);
  expect(gatedRoutes([])).toBe(0);
});

test("the trace says which route was marked and what it answered, or that the mark was taken off", () => {
  expect(gateTrace(false, "/api/admin", example.warned)).toEqual({
    title: "Constant-gate route: /api/admin", detail: "5 different requests all got HTTP 403, 9 bytes, the same body each time",
  });
  expect(gateTrace(true, "/api/admin", example.warned)).toEqual({
    title: "No longer a constant gate: /api/admin", detail: "It had answered HTTP 403, 9 bytes, the same body each time",
  });
  // A record without the numbers still names the route, and claims nothing about the answer.
  expect(gateTrace(false, "/api/admin", {})).toEqual({ title: "Constant-gate route: /api/admin" });
});
