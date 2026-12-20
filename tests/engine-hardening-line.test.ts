import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { engineHardening } from "../src/harnesses/pentest/hardening";
import type { PentestEngineHardening } from "../src/shared/pentest";
import { engineHardeningLine } from "../web/src/pages/pentests/engine-hardening";
import { EngineHardeningNotice } from "../web/src/pages/pentests/PentestSetup";

const facts: PentestEngineHardening = { capabilitiesDropped: true, noNewPrivileges: true, memoryMb: 2048, pidsLimit: 4096 };

describe("the Hardened engine line", () => {
  test("says what the engine's container is held to, and that it still controls Docker", () => {
    const line = engineHardeningLine(facts);
    expect(line.title).toBe("Hardened engine");
    expect(line.detail).toBe("The engine runs with no Linux capabilities, no way to gain privileges, a 2 GB memory limit and a limit of 4096 processes. It can still control Docker on this machine.");
    expect(line.problem).toBeUndefined();
  });

  test("reads the memory in gigabytes only when it is a whole number of them", () => {
    expect(engineHardeningLine({ ...facts, memoryMb: 512 }).detail).toContain("a 512 MB memory limit");
    expect(engineHardeningLine({ ...facts, memoryMb: 1536 }).detail).toContain("a 1536 MB memory limit");
    expect(engineHardeningLine({ ...facts, memoryMb: 4096 }).detail).toContain("a 4 GB memory limit");
  });

  test("names the sandbox runtime when one was asked for, and carries a problem with it", () => {
    expect(engineHardeningLine({ ...facts, sandboxRuntime: "runsc" }).detail).toContain("The sandbox runs under the runsc runtime.");
    expect(engineHardeningLine(facts).detail).not.toContain("runtime");
    const problem = engineHardeningLine({ ...facts, sandboxRuntimeProblem: "OMNIWARRANT_SANDBOX_RUNTIME must be a name." });
    expect(problem.problem).toBe("OMNIWARRANT_SANDBOX_RUNTIME must be a name.");
  });

  test("is built from the facts the server sends, whatever the environment says", () => {
    expect(engineHardeningLine(engineHardening({})).detail).toContain("a 2 GB memory limit and a limit of 4096 processes");
    const bad = engineHardeningLine(engineHardening({ OMNIWARRANT_SANDBOX_RUNTIME: "runsc --privileged" }));
    expect(bad.problem).toContain("OMNIWARRANT_SANDBOX_RUNTIME");
  });
});

describe("the Hardened engine notice", () => {
  test("shows the line as a quiet status, with nothing to click", () => {
    const html = renderToStaticMarkup(createElement(EngineHardeningNotice, { engine: facts }));
    expect(html).toContain("Hardened engine.");
    expect(html).toContain("no Linux capabilities");
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toMatch(/<(button|a|input|select)\b/);
  });

  test("adds an alert when the runtime asked for is not a runtime's name", () => {
    const html = renderToStaticMarkup(createElement(EngineHardeningNotice, { engine: engineHardening({ OMNIWARRANT_SANDBOX_RUNTIME: "no way" }) }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("OMNIWARRANT_SANDBOX_RUNTIME must be the name of a container runtime");
  });
});
