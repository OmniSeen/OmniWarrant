import { expect, test } from "bun:test";
import type { PentestEvent } from "../src/shared/pentest";
import type { PentestIsolation } from "../src/shared/pentest-isolation";
import { isolationView, latestIsolation } from "../web/src/pages/pentests/run-isolation";

// What the isolation card of a run says. The page only draws it, so the wording and the order live here.

const check = (id: string, group: string, ok = true) => ({ id, group, requirement: `Requirement of ${id}`, ok, observed: ok ? "fine" : "not fine" });
const verified: PentestIsolation = {
  status: "verified", backend: "docker", note: "",
  checks: [check("a", "Privileges"), check("b", "Privileges"), check("c", "Mounts"), check("d", "Network"), check("e", "Exit"), check("f", "Egress proxy")],
};

test("a verified sandbox reads \"Isolation verified\" and says how many checks passed before the first command", () => {
  const view = isolationView(verified)!;
  expect(view.tone).toBe("ok");
  expect(view.title).toBe("Isolation verified");
  expect(view.summary).toContain("6 checks passed before the first command");
  expect(view.summary).toContain("egress proxy as the only exit");
  expect(view.groups.map(group => group.name)).toEqual(["Privileges", "Mounts", "Network", "Exit", "Egress proxy"]);
  expect(view.groups.every(group => group.ok)).toBe(true);
});

test("a run with no isolation record shows no card", () => {
  expect(isolationView(undefined)).toBeUndefined();
});

test("a refused run names how many checks were not met, says nothing was sent, and lists the failing group first", () => {
  const refused: PentestIsolation = { ...verified, status: "failed", checks: [check("a", "Privileges"), check("b", "Privileges", false), check("c", "Mounts"), check("d", "Network", false), check("e", "Network", false)] };
  const view = isolationView(refused)!;
  expect(view.tone).toBe("failed");
  expect(view.title).toBe("Isolation not verified");
  expect(view.summary).toBe("3 of 5 checks not met. The run stopped before anything was sent to the target.");
  // Groups with something not met come first, and inside a group the unmet checks come first.
  expect(view.groups.map(group => [group.name, group.ok])).toEqual([["Privileges", false], ["Network", false], ["Mounts", true]]);
  expect(view.groups[0]!.rows.map(row => [row.id, row.ok])).toEqual([["b", false], ["a", true]]);
});

test("a refusal with no check says so instead of counting zero", () => {
  const view = isolationView({ status: "failed", backend: "docker", note: "", checks: [] })!;
  expect(view.summary).toBe("No check could be made. The run stopped before anything was sent to the target.");
  expect(view.groups).toEqual([]);
});

test("a sandbox the engine cannot look inside is not called verified: the card gives the reason", () => {
  const view = isolationView({ status: "unchecked", backend: "remote", note: "the sandbox runs on a remote service", checks: [] })!;
  expect(view.tone).toBe("unchecked");
  expect(view.title).toBe("Isolation not checked");
  expect(view.summary).toBe("the sandbox runs on a remote service");
  expect(isolationView({ status: "unchecked", backend: "remote", note: "", checks: [] })!.summary).toBe("The engine could not look inside this sandbox.");
});

test("a single check reads as one check", () => {
  expect(isolationView({ ...verified, checks: [check("a", "Privileges")] })!.summary).toContain("1 check passed");
});

test("the card is there while the run is still going: the newest isolation event of the run is used", () => {
  const event = (status: string, checks: unknown[]): PentestEvent => ({ at: "2026-12-20T10:00:00Z", event: "isolation", status, backend: "docker", note: "", checks });
  const events: PentestEvent[] = [
    { at: "2026-12-20T09:59:59Z", event: "phase", text: "starting sandbox" },
    event("failed", [check("a", "Privileges", false)]),
    event("verified", [check("a", "Privileges")]),
    { at: "2026-12-20T10:00:05Z", event: "progress", text: "mapping" },
  ];
  expect(latestIsolation(events)?.status).toBe("verified");
  expect(latestIsolation(events.slice(0, 2))?.status).toBe("failed");
  expect(latestIsolation(events.slice(0, 1))).toBeUndefined();
  expect(latestIsolation([])).toBeUndefined();
});

test("an isolation event that says verified over no check is read as failed, so the card never over-claims", () => {
  const events: PentestEvent[] = [{ at: "2026-12-20T10:00:00Z", event: "isolation", status: "verified", backend: "docker", note: "", checks: [] }];
  expect(latestIsolation(events)?.status).toBe("failed");
  expect(isolationView(latestIsolation(events))!.tone).toBe("failed");
});
