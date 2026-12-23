import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { TRACE_LIMIT } from "../src/core/secrets-files";
import { EXCHANGES_LIMIT, fitLines } from "../src/harnesses/pentest/exchanges-file";
import { leaveOut } from "../src/harnesses/pentest/traffic";
import type { PentestTraffic } from "../src/shared/pentest";

/**
 * The size of a run's exchanges.jsonl: the engine stops writing at one number and a continued run adds its parts up under the same one, in whole
 * lines. The number is what lets the file be read in one piece after it was sealed (a third larger than the text).
 */

describe("the size of the file", () => {
  test("it is the number the engine stops one part's file at, written in two languages and kept equal by this test", async () => {
    const source = await readFile(join(import.meta.dir, "..", "src", "harnesses", "pentest", "engine", "src", "ph4", "proxylog.py"), "utf8");
    const written = /^MAX_EXCHANGES_BYTES = (\d+(?: \* \d+)*)$/m.exec(source)?.[1];
    expect(written).toBeDefined();
    expect(written!.split(" * ").reduce((product, factor) => product * Number(factor), 1)).toBe(EXCHANGES_LIMIT);
  });

  test("it is small enough that the file, sealed, is still read in one piece", () => {
    // The base64 of nonce, text and tag, a prefix and a line break, as src/core/secrets.ts seals a value.
    const sealed = (bytes: number) => "enc:v1:".length + Math.ceil((bytes + 12 + 16) / 3) * 4 + 1;
    expect(sealed(EXCHANGES_LIMIT)).toBeLessThanOrEqual(TRACE_LIMIT);
    // Even the largest a trace may be as text is not the file's: a file as large as TRACE_LIMIT would be sealed to a file no reader could open.
    expect(sealed(TRACE_LIMIT)).toBeGreaterThan(TRACE_LIMIT);
  });
});

describe("whole lines in the room there is", () => {
  const lines = ["{\"id\":1}", "{\"id\":2}", "{\"id\":3}", "{\"id\":4}"];
  const text = `${lines.join("\n")}\n`;
  const size = Buffer.byteLength(lines[0]!) + 1;

  test("a text that fits is kept whole, with its line break or without", () => {
    expect(fitLines(text, size * 4)).toEqual({ kept: text, left: 0 });
    expect(fitLines(text, size * 100)).toEqual({ kept: text, left: 0 });
    expect(fitLines(lines.join("\n"), Buffer.byteLength(lines.join("\n")))).toEqual({ kept: lines.join("\n"), left: 0 });
    expect(fitLines("", 0)).toEqual({ kept: "", left: 0 });
  });

  test("a text that does not fit is cut after its last whole line that does, and the lines after it are counted", () => {
    expect(fitLines(text, size * 3)).toEqual({ kept: `${lines.slice(0, 3).join("\n")}\n`, left: 1 });
    expect(fitLines(text, size * 3 + size - 1)).toEqual({ kept: `${lines.slice(0, 3).join("\n")}\n`, left: 1 });
    expect(fitLines(text, size)).toEqual({ kept: `${lines[0]}\n`, left: 3 });
    // The room is for one byte less than a line and its break: no part of a line is kept.
    expect(fitLines(text, size - 1)).toEqual({ kept: "", left: 4 });
    expect(fitLines(text, 0)).toEqual({ kept: "", left: 4 });
    expect(fitLines(text, -5)).toEqual({ kept: "", left: 4 });
  });

  test("a last line with no line break is counted when it is left out, and never cut", () => {
    const open = lines.join("\n");
    expect(fitLines(open, size * 2)).toEqual({ kept: `${lines.slice(0, 2).join("\n")}\n`, left: 2 });
    expect(fitLines(open, Buffer.byteLength(open) - 1)).toEqual({ kept: `${lines.slice(0, 3).join("\n")}\n`, left: 1 });
  });

  test("a character that takes several bytes is never cut in two", () => {
    const accented = ["{\"n\":\"é\"}", "{\"n\":\"日本\"}", "{\"n\":\"x\"}"];
    const all = `${accented.join("\n")}\n`;
    for (let room = 0; room <= Buffer.byteLength(all); room++) {
      const { kept, left } = fitLines(all, room);
      expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(room);
      expect(`${kept}${accented.slice(accented.length - left).join("\n")}${left ? "\n" : ""}`).toBe(all);
      expect(kept === "" || kept.endsWith("\n")).toBe(true);
      expect(kept).not.toContain("\ufffd");
    }
  });
});

describe("what the report says once lines were left out", () => {
  const traffic = (capture?: PentestTraffic["https_capture"]): PentestTraffic => ({ requests_allowed: 5, requests_blocked_out_of_scope: 0, blocked_hosts: [], blocked_reasons: {}, ...(capture ? { https_capture: capture } : {}) });

  test("they leave the exchanges written and join the ones that were not written", () => {
    expect(leaveOut(traffic({ mode: "recorded", exchanges: 6, tunnels: 1 }), 2).https_capture).toEqual({ mode: "recorded", exchanges: 4, tunnels: 1, exchanges_not_written: 2 });
    expect(leaveOut(traffic({ mode: "recorded", exchanges: 6, tunnels: 1, exchanges_not_written: 5 }), 2).https_capture).toMatchObject({ exchanges: 4, exchanges_not_written: 7 });
    expect(leaveOut(traffic({ mode: "recorded", exchanges: 1 }), 9).https_capture).toMatchObject({ exchanges: 0, exchanges_not_written: 9 });
  });

  test("nothing is changed when no line was left out or when the reports said nothing of the recording", () => {
    const said = traffic({ mode: "recorded", exchanges: 6, tunnels: 1 });
    expect(leaveOut(said, 0)).toBe(said);
    expect(leaveOut(said, -1)).toBe(said);
    const silent = traffic();
    expect(leaveOut(silent, 3)).toBe(silent);
  });
});
