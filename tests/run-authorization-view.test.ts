import { describe, expect, test } from "bun:test";
import { recordCard } from "../web/src/pages/pentests/run-authorization";
import { RECORD_PROVES_NOT, SIGNED_NOTE, TAMPER_EVIDENT, UNSIGNED_NOTE, type RecordCheck, type RecordSummary, type RunRecordView } from "../src/shared/authorization-record";

/**
 * The words of the authorization record's card. The check is made elsewhere (tests/authorization-record.test.ts); this is
 * what a person reads of it: Verified or Altered, and never more than a tamper-evident record can say.
 */

const when = (iso: string) => `at ${iso}`;
const summary = (overrides: Partial<RecordSummary> = {}): RecordSummary => ({
  runId: "run-1", engagementId: "eng-1", startedAt: "2026-12-23T10:00:00.000Z", endedAt: "2026-12-23T10:30:00.000Z", state: "complete",
  authorizedBy: "Jordan Lee", reference: "SOW-12", targets: ["staging.example.com", "*.api.example.com"], excluded: ["admin.staging.example.com"],
  consents: [{ action: "start", at: "2026-12-23T09:59:00.000Z", via: "dashboard", authorizedBy: "Jordan Lee" }, { action: "resume", at: "2026-12-23T11:00:00.000Z", via: "assistant", authorizedBy: "Sam Rivera" }],
  journalLines: 5, journalHead: "0123456789abcdef0123456789abcdef", files: 6, bundleFiles: 2, open: false, sealedAt: "2026-12-23T10:30:01.000Z", version: "2.1.1", consentTextSha256: "ab".repeat(32),
  ...overrides,
});
const pass = (label: string): RecordCheck => ({ id: "journal", label, result: "pass" });
const record = (overrides: Partial<RunRecordView> = {}): RunRecordView => ({
  status: "verified", checks: [pass("The journal's lines are chained without a break"), pass("The run's files are the ones recorded when it ended")], summary: summary(),
  signature: { state: "none" }, note: `${UNSIGNED_NOTE} ${RECORD_PROVES_NOT}`, signingOn: false,
  bundle: { bytes: 2048, path: "/data/runs/x.authorization/report-bundle.zip" }, command: "omniwarrant verify /data/runs/x.authorization/report-bundle.zip", ...overrides,
});
const card = (value: RunRecordView, live = false) => recordCard(value, { live, when });

describe("Verified", () => {
  test("says who authorized what and when, how many files still match, and what the record is not", () => {
    const view = card(record());
    expect(view).toMatchObject({ tone: "ok", title: "Verified" });
    expect(view.summary).toBe("All 2 checks passed: the journal is unbroken and 6 files still match what was recorded when the run ended.");
    expect(view.facts).toContainEqual({ label: "Authorized by", value: "Jordan Lee · SOW-12" });
    expect(view.facts).toContainEqual({ label: "Targets", value: "staging.example.com, *.api.example.com" });
    expect(view.facts).toContainEqual({ label: "Excluded", value: "admin.staging.example.com" });
    expect(view.facts).toContainEqual({ label: "Journal", value: "5 lines chained, last 0123456789ab…" });
    expect(view.facts).toContainEqual({ label: "Files recorded", value: "6 files" });
    expect(view.facts).toContainEqual({ label: "Signature", value: "Not signed" });
    expect(view.facts).toContainEqual({ label: "Recorded by", value: "OmniWarrant 2.1.1" });
    expect(view.consents).toEqual([
      "Start confirmed at 2026-12-23T09:59:00.000Z by Jordan Lee (in the dashboard)",
      "Resume confirmed at 2026-12-23T11:00:00.000Z by Sam Rivera (from the Assistant)",
    ]);
    expect(view.note).toContain(TAMPER_EVIDENT);
    expect(view.note).toContain("not signed");
    expect(view.note).toContain(RECORD_PROVES_NOT);
    expect(view.bundle).toEqual({ size: "2 KB", command: "omniwarrant verify /data/runs/x.authorization/report-bundle.zip" });
    expect(view.problems).toEqual([]);
  });

  test("a signed record shows the key to compare, and the words about what a signature gives", () => {
    const view = card(record({ signature: { state: "valid", keyId: "0123456789abcdef" }, note: `${SIGNED_NOTE} ${RECORD_PROVES_NOT}`, signingOn: true }));
    expect(view.facts).toContainEqual({ label: "Signature", value: "Signed · key 0123456789abcdef" });
    expect(view.note).toContain("compare the key's fingerprint");
  });

  test("the card never claims proof, security or impossibility", () => {
    const missing: RecordCheck = { id: "manifest", label: "The run's authorization record is there", result: "fail", detail: "This run was started with an authorization record, and manifest.json is not there: the record was removed or moved." };
    for (const view of [
      card(record()), card(record({ status: "altered", checks: [{ id: "files", label: "Files", result: "fail", detail: "report.md is not what was recorded" }] })),
      card({ status: "altered", checks: [missing], signature: { state: "none" }, note: RECORD_PROVES_NOT, signingOn: false }),
    ]) {
      // Said only to say what it is not ("does not prove ..."): any other use of these words would be a claim the record cannot make.
      const words = `${view.title} ${view.summary} ${view.note}`.replace(/does not prove/g, "").replace(/, not impossible/g, "");
      expect(words).not.toMatch(/\b(prove[sd]?|proof|guarantee[sd]?|secure[sd]?|impossible|unforgeable|legally|tamper-proof)\b/i);
    }
    expect(card(record()).note).toContain("not impossible");
  });

  test("while the run works, a record with no files yet is normal, and says they are recorded at the end", () => {
    const view = card(record({ summary: summary({ open: true, files: 0, endedAt: undefined, state: undefined }), bundle: undefined, command: undefined }), true);
    expect(view).toMatchObject({ tone: "ok", title: "Verified", summary: "The consents and the journal are recorded and intact. The run's files are recorded when it ends." });
    expect(view.facts).toContainEqual({ label: "Files recorded", value: "When the run ends" });
    expect(view.facts).toContainEqual({ label: "Run", value: "Started at 2026-12-23T10:00:00.000Z" });
    expect(view.bundle).toBeUndefined();
  });

  test("a run that stopped before its files were recorded is not called sealed", () => {
    const view = card(record({ summary: summary({ open: true, files: 0, endedAt: undefined, state: undefined }), bundle: undefined, command: undefined }), false);
    expect(view).toMatchObject({ tone: "unchecked", title: "Not sealed" });
    expect(view.summary).toContain("stopped before its files were recorded");
  });
});

describe("Altered", () => {
  test("names what failed, in the title's own sentence and in the list", () => {
    const checks: RecordCheck[] = [
      pass("The manifest is readable"),
      { id: "files", label: "The run's files are the ones recorded when it ended", result: "fail", detail: "report.md is not what was recorded" },
      { id: "journal", label: "The journal's lines are chained without a break", result: "fail", detail: "Line 2 of the journal was changed after it was written" },
    ];
    const view = card(record({ status: "altered", checks }));
    expect(view).toMatchObject({ tone: "failed", title: "Altered" });
    expect(view.summary).toBe("2 checks of 3 failed. Something this record covers was changed after it was written: report.md is not what was recorded");
    expect(view.problems).toEqual([
      "The run's files are the ones recorded when it ended: report.md is not what was recorded",
      "The journal's lines are chained without a break: Line 2 of the journal was changed after it was written",
    ]);
    expect(view.checks.map(check => check.mark)).toEqual(["pass", "FAIL", "FAIL"]);
  });

  test("an invalid signature is said plainly", () => {
    const view = card(record({ status: "altered", signature: { state: "invalid", keyId: "0123456789abcdef" }, checks: [{ id: "signature", label: "The signature is the signature of exactly this manifest", result: "fail", detail: "The manifest was changed after it was signed." }] }));
    expect(view.facts).toContainEqual({ label: "Signature", value: "Does not match the manifest" });
    expect(view.summary).toContain("The manifest was changed after it was signed.");
  });
});

describe("Not fully checked, and no record", () => {
  test("a check that could not be made is not an alteration, and says which", () => {
    const view = card(record({ status: "unchecked", checks: [pass("The manifest is readable"), { id: "files", label: "The run's files", result: "skipped", detail: "Not checked: transcript.jsonl (its encryption key is not available)." }] }));
    expect(view).toMatchObject({ tone: "unchecked", title: "Not fully checked" });
    expect(view.summary).toBe("Nothing was found changed, but 1 check could not be made. Not checked: transcript.jsonl (its encryption key is not available).");
    expect(view.checks.map(check => check.mark)).toEqual(["pass", "skipped"]);
  });

  test("a run from before records were kept has none, and gets one when it is resumed", () => {
    const view = card({ status: "none", checks: [], signature: { state: "none" }, note: "x", signingOn: false });
    expect(view).toMatchObject({ tone: "none", title: "No record" });
    expect(view.summary).toContain("started before authorization records were kept");
    // What it cannot tell is said: a record removed whole from a run is noticed only through the note in the run's own file.
    expect(view.summary).toContain("Nothing in its own file says a record was started for it, and a record that was removed whole is noticed only through that note.");
    expect(view.summary).toContain("Resuming it gives it a record");
    expect(view.facts).toEqual([]);
    expect(card({ status: "none", checks: [], signature: { state: "none" }, note: "x", signingOn: false }, true).summary).toContain("written as the run starts");
  });

  test("a record that is not there for a run that had one is Altered and says why: it is never No record", () => {
    const missing: RecordCheck = {
      id: "manifest", label: "The run's authorization record is there", result: "fail",
      detail: "This run was started with an authorization record, and manifest.json is not there: the record was removed or moved.",
    };
    const view = card({ status: "altered", checks: [missing], signature: { state: "none" }, note: RECORD_PROVES_NOT, signingOn: false });
    expect(view).toMatchObject({ tone: "failed", title: "Altered", facts: [], consents: [] });
    expect(view.summary).toBe(`1 check of 1 failed. ${missing.detail}`);
    expect(view.summary).not.toContain("before authorization records were kept");
    expect(view.problems).toEqual([`${missing.label}: ${missing.detail}`]);
    expect(view.checks).toEqual([{ label: missing.label, mark: "FAIL", detail: missing.detail }]);
    expect(view.note).toBe(RECORD_PROVES_NOT);
    // While the run works the answer is the same: a record that was there and is gone is not one that is about to be written.
    expect(card({ status: "altered", checks: [missing], signature: { state: "none" }, note: RECORD_PROVES_NOT, signingOn: false }, true)).toMatchObject({ tone: "failed", title: "Altered" });
  });

  test("a manifest that cannot be read is Altered, and one from a newer OmniWarrant is not fully checked: neither is No record", () => {
    const unreadable = card({
      status: "altered", signature: { state: "none" }, note: RECORD_PROVES_NOT, signingOn: false,
      checks: [{ id: "manifest", label: "manifest.json is a readable authorization manifest", result: "fail", detail: "manifest.json is not valid JSON." }],
    });
    expect(unreadable).toMatchObject({ tone: "failed", title: "Altered" });
    expect(unreadable.summary).toContain("manifest.json is not valid JSON.");
    const newer = card({
      status: "unchecked", signature: { state: "none" }, note: RECORD_PROVES_NOT, signingOn: false,
      checks: [{ id: "manifest", label: "manifest.json is a readable authorization manifest", result: "skipped", detail: "It was written by a newer OmniWarrant (record format 99); this one reads format 1. Update OmniWarrant to check it." }],
    });
    expect(newer).toMatchObject({ tone: "unchecked", title: "Not fully checked" });
    expect(newer.summary).toBe("Nothing was found changed, but 1 check could not be made. It was written by a newer OmniWarrant (record format 99); this one reads format 1. Update OmniWarrant to check it.");
  });

  test("signing on but a manifest with no signature says so", () => {
    const view = card(record({ signingOn: true }));
    expect(view.facts).toContainEqual({ label: "Signature", value: "Not signed (signing is on, but this run's manifest carries none)" });
  });
});
