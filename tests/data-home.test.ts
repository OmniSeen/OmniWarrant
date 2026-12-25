import { afterEach, expect, test } from "bun:test";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { dataHome } from "../src/core/files";

/**
 * An empty or blank choice of data folder (OMNIWARRANT_HOME=$UNSET in a script, --home "") is no choice: it must not mean "the
 * folder I am standing in", where the settings, the keys and every scan would be written beside the user's code.
 */

const saved = process.env.OMNIWARRANT_HOME;
afterEach(() => { if (saved === undefined) delete process.env.OMNIWARRANT_HOME; else process.env.OMNIWARRANT_HOME = saved; });
const standard = resolve(homedir(), ".omniwarrant");

test("an empty or blank OMNIWARRANT_HOME falls back to the default folder", () => {
  for (const blank of ["", "   ", "\t"]) {
    process.env.OMNIWARRANT_HOME = blank;
    expect(dataHome(), JSON.stringify(blank)).toBe(standard);
  }
});

test("an empty or blank --home falls back to the variable, then to the default folder", () => {
  process.env.OMNIWARRANT_HOME = resolve("from-environment");
  expect(dataHome("")).toBe(resolve("from-environment"));
  expect(dataHome("  ")).toBe(resolve("from-environment"));
  delete process.env.OMNIWARRANT_HOME;
  expect(dataHome("")).toBe(standard);
});

test("a folder that is named is used as named", () => {
  process.env.OMNIWARRANT_HOME = resolve("from-environment");
  expect(dataHome(resolve("chosen"))).toBe(resolve("chosen"));
  expect(dataHome()).toBe(resolve("from-environment"));
});
