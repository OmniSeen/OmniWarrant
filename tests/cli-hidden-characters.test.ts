import { describe, expect, test } from "bun:test";
import { printFindings, safe } from "../src/cli/display";
import { terminalText } from "../src/cli/pentest-display";

// What a person reads in the terminal must be what the name says: a repository's file name or a target's page title is text someone else chose.
const SPOOF = "invoice\u202Etxt.exe \u2066hidden\u2069 zero\u200Bwidth\u200F line\u2028sep\u2029para\uFEFFbom\u00ADsoft\u{E0041}tag";
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/u;

describe("names and titles printed to the terminal", () => {
  test("safe() leaves no direction override, zero-width or invisible character, and no control character", () => {
    const shown = safe(SPOOF);
    expect(HIDDEN.test(shown)).toBe(false);
    expect(shown).toBe("invoice txt.exe  hidden  zero width  line sep para bom soft tag");
    expect(safe("plain/név 日本語.ts \u001b[2J\u009b")).toBe("plain/név 日本語.ts  [2J ");
  });

  test("terminalText() does the same and still keeps the lines and tabs of a report", () => {
    expect(HIDDEN.test(terminalText(SPOOF))).toBe(false);
    expect(terminalText("# R\r\nfile\u202Etxt.exe\tcol\u200B\n\u2066x\u2069\r")).toBe("# R\nfile txt.exe\tcol \n x \n");
  });

  test("a finding's title and file are printed without them", () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (text?: unknown) => { lines.push(String(text)); };
    try {
      printFindings([{ key: "k1", severity: "high", status: "open", validation: "validated", title: "Look at invoice\u202Etxt.exe", root: "/p", file: "zero\u200Bwidth.ts", line: 3 } as never]);
    } finally { console.log = log; }
    expect(lines.join("\n")).toContain("Look at invoice txt.exe");
    expect(HIDDEN.test(lines.join("\n"))).toBe(false);
  });
});
