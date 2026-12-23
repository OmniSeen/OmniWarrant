import { describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SEALED_PREFIX, SecretsLockedError, openVault, readMarker } from "../src/core/secrets";
import { TRACE_FILES, TRACE_LIMIT, aadTrace, disableSecrets, enableSecrets, openTrace, resetSecrets, rotateSecrets, sealRunTraces, secretsReport } from "../src/core/secrets-files";
import { fingerprintRunFiles, runFileState } from "../src/harnesses/pentest/authorization-record";
import { EXCHANGES_LIMIT } from "../src/harnesses/pentest/exchanges-file";
import { COOKIE, damaged, everything, leaks, populate, useSecretsFolders } from "./secrets-fixture";

/**
 * The exchanges the egress proxy records (exchanges.jsonl in a run's folder: the URL, the headers and a preview of the body of every request the
 * proxy could read) are one of the run's raw traces. The proxy hides what it can tell is a credential before it writes a line, and what it cannot
 * tell stays: a cookie that a page echoes in a field with no name for it, say. So the file is sealed with the others when encryption is on, swept by
 * every change of the key, and opened by what reads it; and a record of the run fingerprints it as the text it holds, sealed or not.
 */

const { folder } = useSecretsFolders();

const line = (id: number, preview: string) => JSON.stringify({
  decision: "exchange", id, at: 1_797_000_000 + id, protocol: "https", method: "GET", url: `https://staging.example.com/page/${id}`,
  request: { version: "HTTP/1.1", headers: [["Host", "staging.example.com"]] },
  response: { version: "HTTP/1.1", status: 200, reason: "OK", headers: [["Content-Type", "text/html"]], body: { size: preview.length, sha256: "0".repeat(64), truncated: false, encoding: "text", preview } },
});
/** Two lines, one of which holds a cookie in a field that nothing names as a secret. */
const EXCHANGES = `${line(1, `{"note":"${COOKIE}"}`)}\n${line(2, "hello")}\n`;

/** The data folder of the other secrets tests, with this file added to its one run. */
async function withExchanges() {
  const { home, keyFile } = await folder();
  const saved = await populate(home);
  const path = join(saved.folderOfRun, "exchanges.jsonl");
  await writeFile(path, EXCHANGES, { mode: 0o600 });
  return { home, keyFile, saved, path };
}

describe("the exchanges file is a raw trace", () => {
  test("it is listed with the others, and a sealed one opens only as the file it was sealed for", async () => {
    expect(TRACE_FILES).toEqual(["transcript.jsonl", "proxy-log.jsonl", "exchanges.jsonl"]);
    const { home } = await withExchanges();
    await enableSecrets(home);
    const vault = await openVault(home);
    const sealed = vault.sealAlways(aadTrace("exchanges.jsonl"), EXCHANGES);
    expect(sealed.startsWith(SEALED_PREFIX)).toBe(true);
    expect(sealed).not.toContain(COOKIE);
    expect(openTrace(vault, "exchanges.jsonl", `${sealed}\n`)).toBe(EXCHANGES);
    // Moved to another trace's name it is refused: the name of the place is part of what is authenticated.
    expect(() => openTrace(vault, "proxy-log.jsonl", sealed)).toThrow(SecretsLockedError);
    // What was never sealed is returned as it is.
    expect(openTrace(vault, "exchanges.jsonl", EXCHANGES)).toBe(EXCHANGES);
  });

  test("it is sealed when a run ends and encryption is on, once, and left alone when encryption is off", async () => {
    const { home, saved, path } = await withExchanges();
    // Off: nothing is sealed, nothing is changed.
    expect(await sealRunTraces(await openVault(home), saved.folderOfRun)).toBe(0);
    expect(await readFile(path, "utf8")).toBe(EXCHANGES);
    await enableSecrets(home);
    // On, with a trace that was written readable afterwards (a run that ended after encryption was turned on): all three are sealed, and once.
    await writeFile(path, EXCHANGES, { mode: 0o600 });
    await writeFile(join(saved.folderOfRun, "transcript.jsonl"), `${JSON.stringify({ event: "tool_started", command: `curl -b '${COOKIE}'` })}\n`, { mode: 0o600 });
    await writeFile(join(saved.folderOfRun, "proxy-log.jsonl"), `${JSON.stringify({ decision: "allowed", path: `/a;${COOKIE}` })}\n`, { mode: 0o600 });
    const vault = await openVault(home);
    expect(await sealRunTraces(vault, saved.folderOfRun)).toBe(3);
    const text = await readFile(path, "utf8");
    expect(text.startsWith(SEALED_PREFIX)).toBe(true);
    expect(leaks(text)).toEqual([]);
    expect(openTrace(vault, "exchanges.jsonl", text)).toBe(EXCHANGES);
    expect(await sealRunTraces(vault, saved.folderOfRun)).toBe(0);
    expect(await readFile(path, "utf8")).toBe(text);
  });

  test("a run that recorded nothing has an empty file, which stays as it is", async () => {
    const { home, saved } = await withExchanges();
    await enableSecrets(home);
    const empty = join(saved.folderOfRun, "empty", "exchanges.jsonl");
    await mkdir(join(saved.folderOfRun, "empty"));
    await writeFile(empty, "");
    expect(await sealRunTraces(await openVault(home), join(saved.folderOfRun, "empty"))).toBe(0);
    expect(await readFile(empty, "utf8")).toBe("");
  });

  test("the size the engine stops at, and a continued run's parts are added up under, is sealed and still read in one piece", () => {
    // Sealing makes a trace a third larger (base64) and every reader reads a trace up to TRACE_LIMIT: so the file stays under three quarters of it.
    expect(EXCHANGES_LIMIT * 4 / 3 + 1024).toBeLessThan(TRACE_LIMIT);
    expect(EXCHANGES_LIMIT).toBeLessThanOrEqual(TRACE_LIMIT * 3 / 4);
  });
});

describe("turning encryption on, off, over or away covers it", () => {
  test("turning it on seals the file a run left, and the report counts it among the traces", async () => {
    const { home, saved, path } = await withExchanges();
    expect(leaks(await readFile(path, "utf8"))).toEqual([COOKIE]);
    expect((await secretsReport(home)).traces).toEqual({ sealed: 0, plain: 3 });
    const change = await enableSecrets(home);
    expect(change).toMatchObject({ apiKeys: 2, pentestSecrets: 4, traces: 3, failed: [] });
    const text = await readFile(path, "utf8");
    expect(text.startsWith(SEALED_PREFIX)).toBe(true);
    expect(leaks(await everything(home))).toEqual([]);
    expect((await secretsReport(home)).traces).toEqual({ sealed: 3, plain: 0 });
    expect(await enableSecrets(home)).toMatchObject({ traces: 0, failed: [] });
    expect(await readFile(path, "utf8")).toBe(text);
    // The report is the deliverable and stays readable, as with the other traces.
    expect(await readFile(join(saved.folderOfRun, "report.json"), "utf8")).toContain("findings");
  });

  test("turning it off writes the file back as it was, byte for byte", async () => {
    const { home, path } = await withExchanges();
    await enableSecrets(home);
    expect(await disableSecrets(home)).toMatchObject({ traces: 3, failed: [] });
    expect(await readFile(path, "utf8")).toBe(EXCHANGES);
    expect(await readMarker(home)).toBeUndefined();
  });

  test("a new key seals the file again, and only the new key opens it", async () => {
    const { home, path } = await withExchanges();
    await enableSecrets(home);
    const before = await readFile(path, "utf8");
    expect(await rotateSecrets(home)).toMatchObject({ traces: 3, failed: [] });
    const after = await readFile(path, "utf8");
    expect(after).not.toBe(before);
    expect(after.startsWith(SEALED_PREFIX)).toBe(true);
    expect(openTrace(await openVault(home), "exchanges.jsonl", after)).toBe(EXCHANGES);
    expect(leaks(await everything(home))).toEqual([]);
  });

  test("a sealed file that cannot be opened stops a rotation before anything is written, and the message names it and nothing it holds", async () => {
    const { home, path } = await withExchanges();
    await enableSecrets(home);
    await writeFile(path, `${damaged((await readFile(path, "utf8")).trim())}\n`, { mode: 0o600 });
    const before = await everything(home);
    const failure = await rotateSecrets(home).catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toContain("nothing was replaced");
    expect(failure.message).toContain("exchanges.jsonl");
    expect(leaks(failure.message)).toEqual([]);
    expect(await everything(home)).toBe(before);
  });

  test("with the key lost, a reset forgets the sealed file, as it forgets the other traces, and keeps what the key opens", async () => {
    const { home, keyFile, saved, path } = await withExchanges();
    await enableSecrets(home);
    await rm(keyFile);
    expect(await resetSecrets(home)).toMatchObject({ traces: 3 });
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(join(saved.folderOfRun, "transcript.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(saved.folderOfRun, "report.json"), "utf8")).toContain("findings");
  });
});

describe("the record of a run fingerprints the file as the text it holds", () => {
  test("sealed, readable again, or sealed under another key, it has the same fingerprint, and without the key it is said to be unchecked, never altered", async () => {
    const { home, keyFile, saved, path } = await withExchanges();
    const state = runFileState(home, saved.folderOfRun);
    const readable = await state("exchanges.jsonl");
    if (!("sha256" in readable)) throw new Error("The readable file has no fingerprint.");
    expect(readable).toEqual({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/), bytes: Buffer.byteLength(EXCHANGES) });
    await enableSecrets(home);
    expect(await state("exchanges.jsonl")).toEqual(readable);
    await rotateSecrets(home);
    expect(await state("exchanges.jsonl")).toEqual(readable);
    const files = await fingerprintRunFiles(home, saved.folderOfRun);
    expect(files.find(file => file.path === "exchanges.jsonl")).toEqual({ path: "exchanges.jsonl", ...readable });
    const sealed = await readFile(path, "utf8");
    const keyText = await readFile(keyFile, "utf8");
    await rm(keyFile);
    expect(await state("exchanges.jsonl")).toEqual({ unchecked: "its encryption key is not available" });
    expect(await readFile(path, "utf8")).toBe(sealed);
    await writeFile(keyFile, keyText, { mode: 0o600 });
    await disableSecrets(home);
    expect(await state("exchanges.jsonl")).toEqual(readable);
  });
});
