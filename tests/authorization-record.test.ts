import { describe, expect, test } from "bun:test";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { genesisHash, lineHash, parseJournal, canonicalJson, chainProblem, nextLine, sha256Hex, verifyRecord } from "../src/core/authorization-record";
import { verifyBundleFile } from "../src/core/record-bundle";
import { readZip } from "../src/core/record-zip";
import { disableSigning } from "../src/core/record-signing";
import { fingerprintRunFiles, recordedTarget, runFileState, runRecordSource } from "../src/harnesses/pentest/authorization-record";
import { evidenceRedactor } from "../src/harnesses/pentest/redaction";
import {
  BUNDLE_FILE, CONSENT_QUESTION, CONSENT_STATEMENT, CONSENT_TEXT, CONSENT_WARNING, JOURNAL_FILE, MANIFEST_FILE, SIGNATURE_FILE,
  type JournalKind, type JournalLine, type RecordVerification,
} from "../src/shared/authorization-record";
import { expectMode } from "./platform";
import { ENGAGEMENT, HEADER_VALUE, PASSWORD, RUN, START, consent, useWorlds, world } from "./record-fixture";

/**
 * The authorization record of a run: written when it starts, grows when it is resumed, is completed when it ends, and every
 * change to what it recorded is caught by a check that names it. The tests write real records in a temporary data folder and
 * then change them the ways a person with access to the folder could: a file, a line of the journal, the manifest, the
 * signature. Nothing here talks to a network, a model or Docker.
 */

useWorlds();

const failing = (verification: RecordVerification) => verification.checks.filter(check => check.result === "fail");
const detail = (verification: RecordVerification) => failing(verification).map(check => check.detail).join(" | ");
type World = Awaited<ReturnType<typeof world>>;

describe("the words the manifest fingerprints", () => {
  test("are the words of the consent dialog, so that the fingerprint is of what the person read", async () => {
    // The dialog is the screen the person ticks the box in. If its words change, so must these, and the version that goes with them.
    const dialog = await readFile(join(import.meta.dir, "..", "web", "src", "pages", "pentests", "PentestConsent.tsx"), "utf8");
    const flat = dialog.replace(/\s+/g, " ");
    for (const text of [CONSENT_QUESTION, CONSENT_WARNING, CONSENT_STATEMENT]) expect(flat).toContain(text);
    expect(CONSENT_TEXT).toBe([CONSENT_QUESTION, CONSENT_WARNING, CONSENT_STATEMENT].join("\n"));
  });
});

describe("the record stays on this machine", () => {
  test("none of its modules imports a network module, calls fetch or names a host: it writes files and reads files", async () => {
    const files = [
      "src/shared/authorization-record.ts", "src/core/authorization-record.ts", "src/core/record-zip.ts", "src/core/record-bundle.ts", "src/core/record-signing.ts",
      "src/harnesses/pentest/authorization-record.ts", "src/cli/verify.ts", "src/cli/signing.ts", "web/src/pages/pentests/run-authorization.ts",
    ];
    const network = /node:(?:http|https|http2|net|tls|dgram|dns|child_process)|from "(?:http|https|net|tls|dgram|dns)"|\bfetch\(|XMLHttpRequest|WebSocket|Bun\.(?:serve|connect|listen|spawn)|https?:\/\//;
    for (const file of files) {
      const text = await readFile(join(import.meta.dir, "..", file), "utf8");
      expect(network.test(text) ? file : undefined).toBeUndefined();
    }
  });
});

describe("canonical JSON and the chain", () => {
  test("canonical JSON does not depend on the order keys were written in, and leaves out what is undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"x":2,"y":1}]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  test("a line is chained to the one before it, and its fingerprint covers every field", () => {
    const first = nextLine(RUN, [], "run.started", { a: 1 }, START);
    const second = nextLine(RUN, [first], "run.ended", { b: 2 }, START);
    expect(first.prev).toBe(genesisHash(RUN));
    expect(second.prev).toBe(first.hash);
    expect(chainProblem(RUN, [first, second])).toBeUndefined();
    // The chain begins at a hash that names the run: the same lines in another run's journal do not hold.
    expect(chainProblem("another-run", [first, second])).toMatch(/Line 1 .* chain is broken/);
    for (const change of [{ seq: 9 }, { at: "2030-01-01T00:00:00.000Z" }, { kind: "run.resumed" as const }, { data: { a: 2 } }]) {
      expect(lineHash({ ...first, ...change })).not.toBe(first.hash);
    }
  });

  test("the chain says where it breaks: a changed line, a removed one, a swapped pair, a cut one", () => {
    const a = nextLine(RUN, [], "run.started", { n: 1 }, START);
    const b = nextLine(RUN, [a], "run.resumed", { n: 2 }, START);
    const c = nextLine(RUN, [a, b], "run.ended", { n: 3 }, START);
    expect(chainProblem(RUN, [a, { ...b, data: { n: 99 } }, c])).toMatch(/Line 2 .* was changed/);
    expect(chainProblem(RUN, [a, c])).toMatch(/Line 2 .* numbered 3/);
    expect(chainProblem(RUN, [a, c, b])).toMatch(/Line 2/);
    expect(chainProblem(RUN, [b, c])).toMatch(/Line 1/);
    expect(chainProblem(RUN, [a, b])).toBeUndefined();
    expect(parseJournal("{not json}\n").problem).toMatch(/Line 1 .* not valid JSON/);
    expect(parseJournal(`${JSON.stringify({ ...a, extra: true })}\n`).problem).toMatch(/not a journal line/);
  });
});

describe("a record written as a run goes", () => {
  test("a run that starts, is resumed and ends has a record that checks out, with each consent and the words they saw", async () => {
    const w = await world();
    await w.lay();
    await w.start("start", consent("start", "Jordan Lee", "2026-12-23T09:59:00.000Z"));
    const started = await w.verify();
    // While the run works the record holds the consent and the journal; its files are recorded when it ends.
    expect(started.status).toBe("verified");
    expect(started.summary?.open).toBe(true);
    expect(started.summary?.files).toBe(0);
    await w.end("cancelled");
    await w.start("resume", consent("resume", "Sam Rivera", "2026-12-23T11:00:00.000Z"));
    const resumed = await w.verify();
    expect(resumed.status).toBe("verified");
    expect(resumed.summary?.open).toBe(true);
    await w.write("report.md", "# Report, continued\n");
    await w.end("complete");
    await w.bundle();

    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(failing(result)).toEqual([]);
    expect(result.checks.map(check => check.id)).toEqual(expect.arrayContaining(["manifest", "journal", "head", "consents", "consent-text", "files", "bundle"]));
    const manifest = await w.manifest();
    expect(manifest.format).toBe("omniwarrant-authorization-record");
    expect(manifest.versions.omniwarrant).toBe("9.9.9-test");
    expect(manifest.run).toMatchObject({ id: RUN, engagementId: ENGAGEMENT, startedAt: START, state: "complete", endedAt: "2026-12-23T10:30:00.000Z" });
    expect(manifest.engagement).toMatchObject({
      name: "Staging", targetUrl: "https://staging.example.com", scope: ["staging.example.com", "*.api.example.com"], deny: ["admin.staging.example.com"],
      authorizedBy: "Jordan Lee", reference: "SOW-12", confirmed: true, testAccounts: 1, requestHeaders: 1, sourceCode: false,
      rules: { destructive: false, scanners: true, acceptInvalidTls: false, maxRequestsPerSecond: 20 }, budget: { minutes: 120, usd: 200, tokens: 5_000_000 },
      marker: `X-OmniWarrant-Engagement: ${ENGAGEMENT}`,
    });
    // Each consent, in the order given, with the time the server read it (UTC) and who was named.
    expect(manifest.consents.map(item => [item.action, item.at, item.authorizedBy])).toEqual([
      ["start", "2026-12-23T09:59:00.000Z", "Jordan Lee"], ["resume", "2026-12-23T11:00:00.000Z", "Sam Rivera"],
    ]);
    expect(manifest.consent).toEqual({ version: 1, sha256: sha256Hex(CONSENT_TEXT), text: CONSENT_TEXT });
    // The journal: start, end, resume, end, and the bundle.
    const journal = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(journal.map(line => line.kind)).toEqual(["run.started", "run.ended", "run.resumed", "run.ended", "bundle.created"]);
    expect(manifest.journal).toEqual({ file: JOURNAL_FILE, lines: 5, head: journal[4]!.hash });
    expect(result.summary).toMatchObject({ authorizedBy: "Sam Rivera", reference: "SOW-12", journalLines: 5, open: false, targets: ["staging.example.com", "*.api.example.com"] });
    expect(result.summary?.consents.map(item => item.action)).toEqual(["start", "resume"]);
  });

  test("the record holds no secret: test accounts and header values are counted, never copied", async () => {
    const w = await world();
    await w.finished();
    for (const name of await readdir(w.paths.folder)) {
      if (name === BUNDLE_FILE) continue;
      const text = await readFile(join(w.paths.folder, name), "utf8");
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain("tenant-key-abcdef123456");
      expect(text).not.toContain("a@example.com");
    }
    // The bundle is a copy for sharing: its report is masked as the dashboard shows it, and the originals are not in it.
    const members = readZip(await readFile(w.paths.bundle));
    expect([...members.keys()].sort()).toEqual(["journal.jsonl", "manifest.json", "report.json", "report.md"]);
    for (const data of members.values()) expect(data.toString("utf8")).not.toContain(PASSWORD);
    expect(members.get("report.md")!.toString("utf8")).toContain("[redacted]");
    expect(JSON.parse(members.get("report.json")!.toString("utf8"))).toEqual({ findings: [], note: "password [redacted]" });
    // The manifest still holds the fingerprint of the original, which does hold the password.
    const manifest = await w.manifest();
    const original = Buffer.from(w.files["report.md"]!);
    expect(manifest.files?.find(file => file.path === "report.md")).toEqual({ path: "report.md", sha256: sha256Hex(original), bytes: original.length });
  });

  test("a run with no dialog (started inside the program) has a record with no consents, and says whom the pentest names", async () => {
    const w = await world();
    await w.lay();
    await w.start("start", null);
    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(result.summary).toMatchObject({ authorizedBy: "Jordan Lee", consents: [] });
  });

  test("a resume of a run from before records were kept begins its record there, and says so", async () => {
    const w = await world();
    await w.lay();
    await w.start("resume");
    const journal = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({ kind: "run.started", data: { action: "resume", legacy: true } });
    expect((await w.verify()).status).toBe("verified");
  });

  test("a run that never had a record reads as having none, and closing it makes none up", async () => {
    const w = await world();
    await w.lay();
    expect((await w.verify()).status).toBe("none");
    expect(await w.end()).toBeUndefined();
    expect((await w.verify()).status).toBe("none");
  });

  test("the record's folder is owner-only and sits beside the run, never in the folder the engine writes", async () => {
    const w = await world();
    await w.finished();
    await expectMode(w.paths.folder, 0o700);
    expect(w.paths.folder).toBe(join(w.runs, `${RUN}.authorization`));
    expect((await readdir(w.folder)).sort()).toEqual(Object.keys(w.files).sort());
  });
});

describe("what the record keeps of the pentest's own words", () => {
  // The manifest and the journal travel in the report bundle, which is made to be handed to someone: the words and the address a
  // person typed go through the masker the bundle's report goes through, and the journal and the manifest hold the same masked value.
  const LOGIN = "Hunter2pass";
  const KEY = "sk-test-fake-key-0123456789";
  const FRAGMENT = "fragment-token-abcdef0123456789";
  const BEARER = "abcdefghijklmnop.qrstuvwxyz";

  test("a login in the target's address, a secret in its query and a fragment are in neither the manifest, nor the journal, nor the bundle, and the record still agrees with itself", async () => {
    // `route` is no name a credential is known by: only the owner's own word that this header value is a secret masks it.
    const w = await world({ engagement: { targetUrl: `https://admin:${LOGIN}@staging.example.com:8443/app/v2?api_key=${KEY}&route=${HEADER_VALUE}&tenant=7#access_token=${FRAGMENT}` } });
    await w.lay();
    await w.start();
    await w.end();
    await w.bundle();
    const masked = "https://[redacted]@staging.example.com:8443/app/v2?api_key=[redacted]&route=[redacted]&tenant=7";
    const manifest = await w.manifest();
    expect(manifest.engagement.targetUrl).toBe(masked);
    const journal = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect((journal[0]!.data.engagement as { targetUrl: string }).targetUrl).toBe(masked);
    const texts = [await readFile(w.paths.manifest, "utf8"), await readFile(w.paths.journal, "utf8"), ...[...readZip(await readFile(w.paths.bundle)).values()].map(data => data.toString("utf8"))];
    for (const text of texts) for (const secret of [LOGIN, KEY, FRAGMENT, HEADER_VALUE]) expect(text).not.toContain(secret);
    // What was masked is the same in both, so the comparison of the manifest with the journal, and the bundle, still hold.
    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(result.checks.find(check => check.id === "consents")?.result).toBe("pass");
    expect((await verifyBundleFile(w.paths.bundle)).outcome).toBe("verified");
  });

  test("an address with nothing to mask is kept as it was written, and a login of any shape goes whole", () => {
    const plain = evidenceRedactor([]);
    for (const clean of ["https://staging.example.com", "https://staging.example.com/", "http://10.0.0.5:3000/app", "https://staging.example.com:8443/app/v2?tenant=7&page=2", "https://[::1]:8443/"]) {
      expect(recordedTarget(clean, plain)).toBe(clean);
    }
    const cases: [string, string][] = [
      [`https://admin:${LOGIN}@staging.example.com/`, "https://[redacted]@staging.example.com/"],
      ["https://only-a-name@staging.example.com:8443/a", "https://[redacted]@staging.example.com:8443/a"],
      // A password with an @ in it: all that stands before the last @ is the login, so no part of it is left behind.
      ["https://admin:p@ss@staging.example.com/", "https://[redacted]@staging.example.com/"],
      // A fragment is never sent to a server and is where a token comes back in a redirect: it is not kept.
      ["https://staging.example.com/#/login?token=abcdef", "https://staging.example.com/"],
      ["https://staging.example.com/app?tenant=7#top", "https://staging.example.com/app?tenant=7"],
      [`https://staging.example.com/cb?code=${KEY}&state=7`, "https://staging.example.com/cb?code=[redacted]&state=7"],
    ];
    for (const [written, kept] of cases) expect(recordedTarget(written, plain)).toBe(kept);
    // What the owner supplied is masked in the path and the query, and not in the host: the host is what was authorized.
    const supplied = evidenceRedactor(["acme", PASSWORD]);
    expect(recordedTarget(`https://acme.example.com/acme?pw=${PASSWORD}`, supplied)).toBe("https://acme.example.com/[redacted]?pw=[redacted]");
    // Not an address at all: it is masked as text, never kept whole.
    expect(recordedTarget(`not an address ${PASSWORD}`, supplied)).toBe("not an address [redacted]");
  });

  test("the name, the authorizer, the reference and the consent's own words go through the masker, and the hosts are kept exactly", async () => {
    const reference = `SOW-12 Bearer ${BEARER}`;
    const hosts = ["staging.example.com", "authorization:8443"];
    const w = await world({ engagement: { name: `Staging, password ${PASSWORD}`, scope: hosts, authorization: { authorizedBy: `Jordan Lee ${PASSWORD}`, reference } } });
    await w.lay();
    await w.start("start", { ...consent("start", `Jordan Lee ${PASSWORD}`), reference, targets: hosts });
    await w.end();
    const manifest = await w.manifest();
    expect(manifest.engagement).toMatchObject({ name: "Staging, password [redacted]", authorizedBy: "Jordan Lee [redacted]", reference: "SOW-12 Bearer [redacted]", scope: hosts });
    expect(manifest.consents[0]).toMatchObject({ authorizedBy: "Jordan Lee [redacted]", reference: "SOW-12 Bearer [redacted]", targets: hosts });
    for (const file of [w.paths.manifest, w.paths.journal]) {
      const text = await readFile(file, "utf8");
      for (const secret of [PASSWORD, BEARER]) expect(text).not.toContain(secret);
    }
    expect((await w.verify()).status).toBe("verified");
  });
});

describe("a change to what was recorded is caught, and named", () => {
  test("a file of the run that was changed", async () => {
    const w = await world();
    await w.finished();
    await w.write("report.md", "# Report\n\nNothing was found. (edited)\n");
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(detail(result)).toContain("report.md is not what was recorded");
    expect(detail(result)).not.toContain("report.json");
  });

  test("a file that was removed, and a file that was added", async () => {
    const w = await world();
    await w.finished();
    await rm(join(w.folder, "proxy-log.jsonl"));
    expect(detail(await w.verify())).toContain("proxy-log.jsonl is missing");
    await w.write("proxy-log.jsonl", w.files["proxy-log.jsonl"]!);
    expect((await w.verify()).status).toBe("verified");
    await w.write("evidence/f1/request.http", "GET / HTTP/1.1\n");
    const added = await w.verify();
    expect(added.status).toBe("altered");
    expect(detail(added)).toContain("evidence/f1/request.http is not in the record");
  });

  test("a line of the journal that was edited: the chain breaks at that line", async () => {
    const w = await world();
    await w.finished();
    const text = await readFile(w.paths.journal, "utf8");
    await writeFile(w.paths.journal, text.replace("Jordan Lee", "Mallory Grey"));
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(detail(result)).toMatch(/Line 1 of the journal was changed after it was written/);
  });

  test("the last lines of the journal that were cut off", async () => {
    const w = await world();
    await w.finished();
    const lines = (await readFile(w.paths.journal, "utf8")).trimEnd().split("\n");
    await writeFile(w.paths.journal, `${lines.slice(0, -1).join("\n")}\n`);
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(detail(result)).toMatch(/journal has 2 lines, the manifest names 3/);
  });

  test("a consent in the manifest that does not match the journal", async () => {
    const w = await world();
    await w.finished();
    const manifest = await w.manifest();
    manifest.consents[0] = { ...manifest.consents[0]!, authorizedBy: "Mallory Grey" };
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toContain("consents");
  });

  test("a scope in the manifest that was widened", async () => {
    const w = await world();
    await w.finished();
    const manifest = await w.manifest();
    manifest.engagement.scope = [...manifest.engagement.scope, "*.example.org"];
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(failing(await w.verify()).map(check => check.id)).toContain("consents");
  });

  test("the consent text and its fingerprint must agree", async () => {
    const w = await world();
    await w.finished();
    const manifest = await w.manifest();
    manifest.consent.text = `${CONSENT_TEXT}\nAnd I may test anything.`;
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(failing(await w.verify()).map(check => check.id)).toContain("consent-text");
  });

  test("the list of files in the manifest that was edited to match an edited file", async () => {
    const w = await world();
    await w.finished();
    await w.write("report.md", "# Report\n\nNothing was found. (edited)\n");
    const manifest = await w.manifest();
    const edited = Buffer.from("# Report\n\nNothing was found. (edited)\n");
    manifest.files = manifest.files!.map(file => (file.path === "report.md" ? { ...file, sha256: sha256Hex(edited), bytes: edited.length } : file));
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toContain("files");
  });

  test("a manifest edited to name a file outside the run's folder opens nothing outside it", async () => {
    const w = await world();
    await w.finished();
    // A file next to the run's folder, which a path with ".." in it would reach.
    await writeFile(join(w.runs, "outside.txt"), "not part of the run");
    const state = runFileState(w.home, w.folder, w.env);
    for (const path of ["../outside.txt", "a/../../outside.txt", "/etc/passwd", "C:/Windows/win.ini", "..\\outside.txt", "report.md/../../outside.txt"]) expect(await state(path)).toEqual({ missing: true });
    // A plain path inside the folder is read as usual.
    expect(await state("report.md")).toEqual({ sha256: sha256Hex(Buffer.from(w.files["report.md"]!)), bytes: Buffer.byteLength(w.files["report.md"]!) });
    // And a manifest that lists such a path is altered, whatever else it says.
    const manifest = await w.manifest();
    manifest.files = [...manifest.files!, { path: "../outside.txt", sha256: sha256Hex("not part of the run"), bytes: 19 }];
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    expect((await w.verify()).status).toBe("altered");
  });

  test("a manifest, a journal or a bundle that is gone, or not a record at all", async () => {
    const w = await world();
    await w.finished();
    await rm(w.paths.journal);
    expect(detail(await w.verify())).toContain("journal.jsonl is missing");
    await writeFile(w.paths.manifest, "{ not json");
    expect(detail(await w.verify())).toContain("not valid JSON");
    await writeFile(w.paths.manifest, JSON.stringify({ format: "something else" }));
    expect((await w.verify()).status).toBe("altered");
  });

  test("a bundle that was removed is not checked, and says so; one that was changed is altered", async () => {
    const w = await world();
    await w.finished();
    const bytes = await readFile(w.paths.bundle);
    await rm(w.paths.bundle);
    const gone = await w.verify();
    expect(gone.status).toBe("unchecked");
    expect(gone.checks.find(check => check.id === "bundle")).toMatchObject({ result: "skipped" });
    // A bundle made again from other bytes is not the one made for this record.
    const members = readZip(bytes);
    members.set("report.md", Buffer.from("# a different report\n"));
    const { writeZip } = await import("../src/core/record-zip");
    await writeFile(w.paths.bundle, writeZip([...members].map(([name, data]) => ({ name, data })), new Date(START)));
    const changed = await w.verify();
    expect(changed.status).toBe("altered");
    expect(detail(changed)).toContain("report.md is not what was recorded");
  });

  test("a record that already did not hold together is never cleaned by what is written after it", async () => {
    const w = await world();
    await w.lay();
    await w.start();
    await w.end("cancelled");
    const text = await readFile(w.paths.journal, "utf8");
    await writeFile(w.paths.journal, text.replace("Jordan Lee", "Mallory Grey"));
    // A resume writes after the damaged journal. The new lines are chained after it, and the record marks what it found.
    await w.start("resume");
    await w.end("complete");
    const result = await w.verify();
    expect(result.status).toBe("altered");
    const journal = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(journal.map(line => line.kind)).toContain("integrity.failed");
    expect(detail(result)).toMatch(/noted, at .*, that its journal no longer matched/);
  });

  test("a manifest that was removed is not made good by writing a new one: the record notes the gap, and the journal is damaged for good", async () => {
    const w = await world();
    await w.lay();
    await w.start();
    await w.end("cancelled");
    await rm(w.paths.manifest);
    await rm(w.paths.signature, { force: true });
    expect((await w.verify()).status).toBe("none");
    // The next write finds a journal with no manifest, notes it in the chain, and goes on: the new manifest is consistent, the record is not clean.
    await w.start("resume");
    await w.end("complete");
    const result = await w.verify();
    expect(result.status).toBe("altered");
    const journal = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(journal.find(line => line.kind === "integrity.failed")?.data.reason).toBe("The manifest is missing.");
    expect(failing(result).map(check => check.id)).toEqual(["journal"]);
  });

  test("a journal that was removed is not made good by writing a new one: the record notes the gap, and the run is not taken for one from before records were kept", async () => {
    const w = await world();
    await w.lay();
    await w.start();
    await w.end("cancelled");
    await rm(w.paths.journal);
    expect(detail(await w.verify())).toContain("journal.jsonl is missing");
    // The manifest is still there, so the journal was removed: that is not "no journal". The resume begins a new chain behind a line that says so.
    await w.start("resume", consent("resume", "Sam Rivera", "2026-12-23T11:00:00.000Z"));
    const lines = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(lines.map(line => line.kind)).toEqual(["integrity.failed", "run.started"]);
    expect(lines[0]!.data.reason).toBe("The journal is missing.");
    expect(lines[1]!.data).toMatchObject({ action: "resume", consent: { authorizedBy: "Sam Rivera" } });
    // A run from before records were kept says so on its first line; this one did not begin late, its journal was lost.
    expect(lines[1]!.data.legacy).toBeUndefined();
    await w.end("complete");
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toEqual(["journal"]);
    expect(detail(result)).toMatch(/noted, at .*, that its journal no longer matched/);
  });

  test("a signed record whose journal was removed is signed again by the next write and still reads as altered", async () => {
    const w = await world({ signing: true });
    await w.lay();
    await w.start();
    await w.end("cancelled");
    await rm(w.paths.journal);
    await w.start("resume");
    await w.end("complete");
    const result = await w.verify();
    // The signature is of the manifest as it is now, so it holds; what the record noted about its journal is what keeps it from reading as clean.
    expect(result.signature.state).toBe("valid");
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toEqual(["journal"]);
  });

  test("a record that is gone for a run that had one reads as altered, and as none only for a run nothing says had one", async () => {
    const w = await world();
    await w.lay();
    await w.start();
    await w.end("cancelled");
    await rm(w.paths.folder, { recursive: true, force: true });
    // Nothing says this run had a record: it reads as one from before records were kept.
    expect((await w.verify()).status).toBe("none");
    // The run's own file says it had one, so a folder with nothing in it is a record that was removed.
    const gone = await w.verify(true);
    expect(gone.status).toBe("altered");
    expect(gone.summary).toBeUndefined();
    expect(failing(gone)).toEqual([expect.objectContaining({ label: "The run's authorization record is there" })]);
    expect(detail(gone)).toContain("manifest.json is not there");
    // With no manifest there is nothing to say about a signature, and nothing is said.
    expect(gone.note).not.toContain("not signed");
    // Written to again, the gap is in the chain, and the run is still not one from before records were kept.
    await w.start("resume", consent("resume"), true);
    const lines = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    expect(lines.map(line => line.kind)).toEqual(["integrity.failed", "run.started"]);
    expect(lines[0]!.data.reason).toBe("The authorization record is missing.");
    expect(lines[1]!.data.legacy).toBeUndefined();
    expect((await w.verify(true)).status).toBe("altered");
  });

  test("closing a run whose journal cannot be continued is said, and a run with no record at all has nothing to close", async () => {
    // A manifest with no journal beside it, and a journal that cannot be read, are not "no record": the caller is told.
    const cut = await world();
    await cut.lay();
    await cut.start();
    await rm(cut.paths.journal);
    await expect(cut.end("complete")).rejects.toThrow("The journal is missing");
    const garbled = await world();
    await garbled.lay();
    await garbled.start();
    await writeFile(garbled.paths.journal, "{not json}\n");
    await expect(garbled.end("complete")).rejects.toThrow("Line 1 of the journal is not valid JSON");
    // A record whose folder is gone entirely has nothing left to close; the card says it is gone, from the run's own word that it had one.
    const gone = await world();
    await gone.lay();
    await gone.start();
    await rm(gone.paths.folder, { recursive: true, force: true });
    expect(await gone.end("complete")).toBeUndefined();
    expect((await gone.verify(true)).status).toBe("altered");
  });

  test("a record written by a newer OmniWarrant is not called altered: it is not checked", async () => {
    const w = await world();
    await w.finished();
    const manifest = await w.manifest();
    await writeFile(w.paths.manifest, `${JSON.stringify({ ...manifest, formatVersion: 99 })}\n`);
    const result = await w.verify();
    expect(result.status).toBe("unchecked");
    expect(result.checks[0]?.detail).toContain("newer OmniWarrant");
  });
});

describe("without a signature", () => {
  test("the record says it is not signed and what that means, and a coherent rewrite is not claimed to be impossible", async () => {
    const w = await world();
    await w.finished();
    const result = await w.verify();
    expect(result.signature).toEqual({ state: "none" });
    expect(result.note).toContain("not signed");
    expect(result.note).toContain("detectable");
    expect(result.note).toContain("anyone who can rewrite all of them can make them agree again");
    expect(result.note).toContain("does not prove");
    expect((await w.manifest()).signing).toEqual({ requested: false });
  });
});

describe("with a signature", () => {
  test("every write of the manifest is signed with the key of this installation, and the signature covers the exact bytes", async () => {
    const w = await world({ signing: true });
    await w.finished();
    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(result.signature.state).toBe("valid");
    expect(result.signature.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(result.note).toContain("compare the key's fingerprint");
    expect((await w.manifest()).signing).toEqual({ requested: true, keyId: result.signature.keyId });
    // The key file is outside the data folder, owner-only, and holds a private key the record never carries.
    const keyFile = w.env.OMNIWARRANT_SIGNING_KEY_FILE!;
    await expectMode(keyFile, 0o600);
    const key = await readFile(keyFile, "utf8");
    expect(key).toContain("PRIVATE KEY");
    for (const name of await readdir(w.paths.folder)) {
      if (name !== BUNDLE_FILE) expect(await readFile(join(w.paths.folder, name), "utf8")).not.toContain("PRIVATE KEY");
    }
    // The bundle carries the same signature, and checks out offline.
    const offline = await verifyBundleFile(w.paths.bundle);
    expect(offline.outcome).toBe("verified");
    expect(offline.verification?.signature).toMatchObject({ state: "valid", keyId: result.signature.keyId });
  });

  test("a manifest changed after it was signed, even by one character, no longer holds", async () => {
    const w = await world({ signing: true });
    await w.finished();
    const text = await readFile(w.paths.manifest, "utf8");
    await writeFile(w.paths.manifest, text.replace("Staging", "Stagimg"));
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(result.signature.state).toBe("invalid");
    expect(detail(result)).toContain("changed after it was signed");
  });

  test("someone who rewrites the journal and the manifest to agree, without the key, cannot make the signature hold", async () => {
    const w = await world({ signing: true });
    await w.finished();
    // The rewrite: a different authorizer in the first line, every later line chained again, the manifest's head and consent copied to match.
    const lines = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    const rebuilt: typeof lines = [];
    for (const line of lines) {
      const data = rebuilt.length === 0 ? { ...line.data, consent: { ...(line.data.consent as object), authorizedBy: "Mallory Grey" } } : line.data;
      rebuilt.push(nextLine(RUN, rebuilt, line.kind, data, line.at));
    }
    await writeFile(w.paths.journal, `${rebuilt.map(line => JSON.stringify(line)).join("\n")}\n`);
    const manifest = await w.manifest();
    manifest.journal = { ...manifest.journal, head: rebuilt[rebuilt.length - 1]!.hash };
    manifest.consents[0] = { ...manifest.consents[0]!, authorizedBy: "Mallory Grey" };
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = await w.verify();
    // The chain, the head and the consents now agree: only the signature, which needs the key, still says it was changed. The
    // bundle made earlier carries the manifest as it was, so the folder's new one is not the one it was made for.
    expect(failing(result).map(check => check.id)).toEqual(["signature", "bundle"]);
    expect(result.status).toBe("altered");
    // A copy of the bundle handed out before the rewrite still checks out by itself, signature included.
    expect((await verifyBundleFile(w.paths.bundle)).outcome).toBe("verified");
  });

  test("a signature that was removed from a manifest that says it was signed", async () => {
    const w = await world({ signing: true });
    await w.finished();
    await rm(w.paths.signature);
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(detail(result)).toContain(`${SIGNATURE_FILE} is not there`);
  });

  test("a signature made with another key does not match the manifest's fingerprint pin, and a damaged one is refused", async () => {
    const w = await world({ signing: true });
    await w.finished();
    const signature = JSON.parse(await readFile(w.paths.signature, "utf8")) as Record<string, string>;
    await writeFile(w.paths.signature, JSON.stringify({ ...signature, signature: Buffer.alloc(64, 1).toString("base64") }));
    expect(detail(await w.verify())).toContain("signature does not match the manifest");
    await writeFile(w.paths.signature, JSON.stringify({ ...signature, keyId: "0000000000000000" }));
    expect(detail(await w.verify())).toContain("fingerprint");
    await writeFile(w.paths.signature, "not a signature");
    expect(detail(await w.verify())).toContain("not a signature this program can read");
  });

  test("turning signing off leaves earlier runs signed and checkable, and a later seal drops the signature of the manifest it replaced", async () => {
    const w = await world({ signing: true });
    await w.lay();
    await w.start();
    expect((await w.verify()).signature.state).toBe("valid");
    await disableSigning(w.home, w.env);
    // The next write of the manifest is not signed, so the old signature (of the old manifest) is removed rather than left to disagree with it.
    await w.end();
    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(result.signature.state).toBe("none");
    expect((await w.manifest()).signing).toEqual({ requested: false });
  });

  test("signing that is on but cannot be done says why in the manifest, holds nothing up, and is not mistaken for a removed signature", async () => {
    const w = await world({ signing: true });
    await rm(w.env.OMNIWARRANT_SIGNING_KEY_FILE!);
    await w.lay();
    await w.start();
    await w.end();
    const manifest = await w.manifest();
    expect(manifest.signing.requested).toBe(true);
    expect(manifest.signing.problem).toContain("signing key is not there");
    const result = await w.verify();
    expect(result.status).toBe("verified");
    expect(result.signature.state).toBe("none");
  });
});

describe("each check that ties the manifest to the journal catches its own change", () => {
  /**
   * Writes the journal again with some lines changed, each chained to the one before, and the manifest again naming its head: what the
   * change does is then the only thing wrong with the record, so only the check that is meant to see it can fail.
   */
  async function rewrite(w: World, change: (line: JournalLine, index: number) => { kind?: JournalKind; data?: Record<string, unknown> }) {
    const lines = parseJournal(await readFile(w.paths.journal, "utf8")).lines;
    const rebuilt: JournalLine[] = [];
    for (const [index, line] of lines.entries()) {
      const changed = change(line, index);
      rebuilt.push(nextLine(RUN, rebuilt, changed.kind ?? line.kind, changed.data ?? line.data, line.at));
    }
    await writeFile(w.paths.journal, `${rebuilt.map(line => JSON.stringify(line)).join("\n")}\n`);
    const manifest = await w.manifest();
    manifest.journal = { ...manifest.journal, lines: rebuilt.length, head: rebuilt[rebuilt.length - 1]!.hash };
    await writeFile(w.paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  /** A run that was started, stopped, resumed and ended: start, end, resume, end. */
  async function resumed() {
    const w = await world();
    await w.lay();
    await w.start("start");
    await w.end("cancelled");
    await w.start("resume");
    await w.end("complete");
    expect((await w.verify()).status).toBe("verified");
    return w;
  }

  test("how the run ended, in the manifest, must be what the journal recorded: its state and its time", async () => {
    const w = await world();
    await w.lay();
    await w.start();
    await w.end("failed");
    const manifest = await w.manifest();
    expect(manifest.run).toMatchObject({ state: "failed", endedAt: "2026-12-23T10:30:00.000Z" });
    expect((await w.verify()).status).toBe("verified");
    // Each change alone, with the files, the journal and the consents as they were: a run that failed made to read as complete, and the time moved or taken away.
    for (const run of [{ ...manifest.run, state: "complete" }, { ...manifest.run, endedAt: "2026-12-23T10:31:00.000Z" }, { ...manifest.run, endedAt: undefined }]) {
      await writeFile(w.paths.manifest, `${JSON.stringify({ ...manifest, run }, null, 2)}\n`);
      const result = await w.verify();
      expect(result.status).toBe("altered");
      expect(failing(result).map(check => check.id)).toEqual(["files"]);
      expect(detail(result)).toContain("how the run ended, is not what the journal recorded");
    }
  });

  test("a journal that starts the run twice is not accepted, though its chain holds and the manifest names its head", async () => {
    const w = await resumed();
    // The resume's line is written again as a second start: every link and the manifest's head are correct, and the consents are the same.
    await rewrite(w, (_line, index) => (index === 2 ? { kind: "run.started" } : {}));
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toEqual(["consents"]);
    expect(result.checks.find(check => check.id === "journal")?.result).toBe("pass");
    expect(result.checks.find(check => check.id === "head")?.result).toBe("pass");
  });

  test("a line that names another run is not accepted, though its chain holds and the manifest names its head", async () => {
    const w = await resumed();
    await rewrite(w, (line, index) => (index === 2 ? { data: { ...line.data, runId: "11111111-2222-4333-8444-555555555555" } } : {}));
    const result = await w.verify();
    expect(result.status).toBe("altered");
    expect(failing(result).map(check => check.id)).toEqual(["consents"]);
    expect(result.checks.find(check => check.id === "journal")?.result).toBe("pass");
  });
});

describe("fingerprinting the run's files", () => {
  test("every file of the run's folder is listed with its SHA-256 and size, in order, folders included", async () => {
    const w = await world();
    await w.lay();
    await w.write("evidence/f1/response.http", "HTTP/1.1 200 OK\n");
    const files = await fingerprintRunFiles(w.home, w.folder, w.env);
    expect(files.map(file => file.path)).toEqual([...Object.keys(w.files), "evidence/f1/response.http"].sort());
    for (const file of files) {
      const bytes = Buffer.from(file.path === "evidence/f1/response.http" ? "HTTP/1.1 200 OK\n" : w.files[file.path]!);
      expect(file).toEqual({ path: file.path, sha256: sha256Hex(bytes), bytes: bytes.length });
    }
  });

  test("a source of files that holds no originals, such as a bundle, checks the list against the journal and leaves the originals alone", async () => {
    const w = await world();
    await w.finished();
    const source = runRecordSource(w.home, w.runs, RUN, w.env);
    const result = await verifyRecord({ record: source.record });
    expect(result.status).toBe("verified");
    expect(result.checks.find(check => check.id === "files")?.detail).toContain("originals stay on the machine");
  });

  test("the bundle is made again on request and holds the same masked files", async () => {
    const w = await world();
    await w.finished();
    const first = readZip(await readFile(w.paths.bundle));
    await w.bundle();
    const second = readZip(await readFile(w.paths.bundle));
    expect(new Map([...second].filter(([name]) => name === "report.md" || name === "report.json"))).toEqual(new Map([...first].filter(([name]) => name === "report.md" || name === "report.json")));
    expect(parseJournal(await readFile(w.paths.journal, "utf8")).lines.filter(line => line.kind === "bundle.created")).toHaveLength(2);
    expect((await w.verify()).status).toBe("verified");
  });

  test("evidence the run kept for its findings goes into the bundle masked, and what is not text or too large is left out by name", async () => {
    const w = await world();
    await w.lay();
    await w.write("evidence/f1/request.http", `GET /login HTTP/1.1\nAuthorization: Bearer abcdefghijklmnop.qrstuvwxyz.0123456789\nX-Pass: ${PASSWORD}\n`);
    await writeFile(join(w.folder, "evidence", "f1", "response.bin"), Buffer.from([1, 2, 0, 3]));
    await w.start();
    await w.end();
    await w.bundle();
    const members = readZip(await readFile(w.paths.bundle));
    expect(members.has("evidence/f1/request.http")).toBe(true);
    expect(members.get("evidence/f1/request.http")!.toString("utf8")).not.toContain(PASSWORD);
    expect(members.get("evidence/f1/request.http")!.toString("utf8")).not.toContain("abcdefghijklmnop.qrstuvwxyz");
    expect(members.has("evidence/f1/response.bin")).toBe(false);
    expect((await w.manifest()).bundle?.skipped).toEqual([{ path: "evidence/f1/response.bin", reason: "it is not text" }]);
    expect((await w.verify()).status).toBe("verified");
  });
});
