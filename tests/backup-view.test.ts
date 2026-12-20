import { describe, expect, test } from "bun:test";
import {
  ARCHIVE_SUFFIX, BACKUP_PREFIX, EVIDENCE_NOTE, KEY_NOTE, LEFT_OUT, LEFT_OUT_SENTENCE, SAFETY_PREFIX, backupFileName, backupLines, describeContents, formatSize, formatWhen, parseBackupName,
  previewLines, restoreReady, restoreWarning, restoredLines, skippedSentence,
  type BackupInfo, type BackupReport,
} from "../src/shared/backup";

/** The words and names of backups, which the terminal and Settings > Data share, and the rule for the Restore button. */

const info = (extra: Partial<BackupInfo> = {}): BackupInfo => ({
  name: "omniwarrant-backup-20261220T101530Z.tar.gz", createdAt: "2026-12-20T10:15:30.000Z", program: "2.1.1", dataVersion: 1,
  contents: { scans: 3, pentests: 2, runs: 5, chats: 4, files: 123, bytes: 4_400_000 }, testAccountsLeftOut: 2, keepsTestAccounts: false, skipped: [], ...extra,
});
const report = (extra: Partial<BackupReport> = {}): BackupReport => ({ info: info(), path: "/data/backups/x.tar.gz", archiveBytes: 1_200_000, pruned: [], ...extra });

describe("backup names", () => {
  test("a name says its kind and its time, and reads back the same", () => {
    const when = new Date("2026-12-20T10:15:30.456Z");
    expect(backupFileName("backup", when)).toBe("omniwarrant-backup-20261220T101530Z.tar.gz");
    expect(backupFileName("before-restore", when)).toBe("omniwarrant-before-restore-20261220T101530Z.tar.gz");
    expect(backupFileName("backup", when, 2)).toBe("omniwarrant-backup-20261220T101530Z-2.tar.gz");
    expect(parseBackupName(backupFileName("backup", when))).toEqual({ kind: "backup", createdAt: "2026-12-20T10:15:30.000Z", sequence: 1 });
    expect(parseBackupName(backupFileName("before-restore", when, 7))).toEqual({ kind: "before-restore", createdAt: "2026-12-20T10:15:30.000Z", sequence: 7 });
    expect(BACKUP_PREFIX + SAFETY_PREFIX + ARCHIVE_SUFFIX).toContain("omniwarrant-");
  });

  test("anything else is not a name of this program's: a backup of the owner's own, a made-up date, another case, another suffix", () => {
    for (const name of [
      "omniwarrant-backup-foo.tar.gz", "omniwarrant-backup-20261220T101530Z.tgz", "omniwarrant-backup-20261220T101530Z.tar.gz.partial", "OMNIWARRANT-BACKUP-20261220T101530Z.tar.gz",
      "omniwarrant-backup-20261320T101530Z.tar.gz", "omniwarrant-backup-20260230T101530Z.tar.gz", "omniwarrant-backup-20261220T250000Z.tar.gz", "omniwarrant-backup-99999999T999999Z.tar.gz",
      "omniwarrant-backup-20261220T101530Z-.tar.gz", "omniwarrant-backup-20261220T101530Z-1234.tar.gz", "x/omniwarrant-backup-20261220T101530Z.tar.gz", "..\\omniwarrant-backup-20261220T101530Z.tar.gz",
      " omniwarrant-backup-20261220T101530Z.tar.gz", "",
    ]) expect(parseBackupName(name), name).toBeUndefined();
  });
});

describe("the words", () => {
  test("sizes and times", () => {
    expect(formatSize(0)).toBe("1 KB");
    expect(formatSize(2048)).toBe("2 KB");
    expect(formatSize(5 * 2 ** 20)).toBe("5.0 MB");
    expect(formatSize(3 * 2 ** 30)).toBe("3.0 GB");
    expect(formatWhen("2026-12-20T10:15:30.000Z")).toBe("2026-12-20 10:15 UTC");
  });

  test("what an archive holds, in the singular and the plural", () => {
    expect(describeContents(info().contents)).toBe("3 scans, 2 pentests (5 runs) and 4 chats: 123 files, 4.2 MB");
    expect(describeContents({ scans: 1, pentests: 1, runs: 0, chats: 1, files: 1, bytes: 10 })).toBe("1 scan, 1 pentest and 1 chat: 1 file, 1 KB");
    expect(describeContents({ scans: 0, pentests: 0, runs: 0, chats: 0, files: 1, bytes: 10 })).toBe("0 scans, 0 pentests and 0 chats: 1 file, 1 KB");
  });

  test("after a backup: where it stands, that it was checked, what pentests lost, what was not saved, what was removed", () => {
    const lines = backupLines(report({ pruned: ["a", "b"], info: info({ skipped: [{ path: "p", reason: "links are not followed" }, { path: "q", reason: "links are not followed" }] }) }), 10);
    expect(lines[0]).toBe("Backed up 3 scans, 2 pentests (5 runs) and 4 chats: 123 files, 4.2 MB. The archive is 1.1 MB, readable by you only, and was read back and checked.");
    expect(lines).toContain("2 pentests come back without their test accounts and header values: add them again after a restore.");
    expect(lines).toContain("2 files or folders were left out (links are not followed).");
    expect(lines).toContain("Removed 2 older backups; the newest 10 are kept.");
    const one = backupLines(report({ info: info({ testAccountsLeftOut: 1 }) }));
    expect(one).toContain("1 pentest comes back without its test accounts and header values: add them again after a restore.");
    expect(backupLines(report({ info: info({ testAccountsLeftOut: 0 }) })).length).toBe(1);
    expect(skippedSentence([])).toBe("");
  });

  test("before a restore: that every file was read, when it was made, what it holds, and what a safety copy is", () => {
    const lines = previewLines(info());
    expect(lines[0]).toContain("is an intact OmniWarrant backup: every file in it was read and checked.");
    expect(lines).toContain("Made 2026-12-20 10:15 UTC by OmniWarrant 2.1.1 (data version 1).");
    expect(lines).toContain("It holds 3 scans, 2 pentests (5 runs) and 4 chats: 123 files, 4.2 MB.");
    expect(lines).toContain("2 pentests in it have no test accounts or header values: they were left out of the backup.");
    const safety = previewLines(info({ keepsTestAccounts: true, testAccountsLeftOut: 0 }));
    expect(safety.join("\n")).toContain("it keeps the test accounts and header values of the pentests. Keep it private.");
    expect(previewLines(info({ skipped: [{ path: "p", reason: "links are not followed" }] })).join("\n")).toContain("When it was made, 1 file or folder was left out (links are not followed).");
  });

  test("after a restore: what came back, what was kept to go back to, and that nothing was started", () => {
    const lines = restoredLines({ restored: info(), safetyCopy: { name: "omniwarrant-before-restore-20261220T110000Z.tar.gz", path: "/p" }, converted: 3 });
    expect(lines[0]).toBe("Restored 3 scans, 2 pentests (5 runs) and 4 chats: 123 files, 4.2 MB from omniwarrant-backup-20261220T101530Z.tar.gz.");
    expect(lines.join("\n")).toContain("3 files were brought up to this version's data format; a copy of each is kept beside it, ending in .bak.");
    expect(lines.join("\n")).toContain("What was here before is saved as omniwarrant-before-restore-20261220T110000Z.tar.gz. Restoring that one goes back.");
    expect(lines.join("\n")).toContain("Saved provider keys were not changed. Nothing was started: a pentest still asks for its consent when it is run.");
    expect(lines.at(-1)).toContain("omniwarrant secrets status");
    expect(restoredLines({ restored: info(), converted: 0 }).join("\n")).not.toContain("What was here before");
  });
});

describe("what a backup leaves out is said in the same words everywhere", () => {
  test("keys, test-account passwords, header values, key files and account tokens, with no option to add them", () => {
    const everything = LEFT_OUT.map(item => `${item.what} ${item.why}`).join("\n");
    for (const word of ["credentials.json", "Test-account passwords", "request-header values", "secret.key", "account.json", "account token never leaves the machine", "outbound connections"]) expect(everything).toContain(word);
    for (const word of ["provider keys", "test-account passwords", "header values", "key files", "account tokens"]) expect(LEFT_OUT_SENTENCE).toContain(word);
    expect(LEFT_OUT_SENTENCE).toContain("never put in a backup");
    expect(EVIDENCE_NOTE).toContain("session cookies and tokens");
    expect(EVIDENCE_NOTE).toContain("Keep the archive private");
    // The lesson of backing up data that is encrypted: the key is never in the archive, so it must be kept apart, and without it the archive is useless.
    expect(KEY_NOTE).toContain("never holds a key");
    expect(KEY_NOTE).toContain("apart from the archive");
    expect(KEY_NOTE).toContain("without its key cannot be used");
    expect(restoreWarning("/data/backups")).toContain("Your saved provider keys stay as they are.");
    expect(restoreWarning("/data/backups")).toContain("saved first, in /data/backups");
    expect(restoreWarning()).not.toContain("saved first");
  });
});

describe("the Restore button", () => {
  test("needs an archive that was read and found intact, the person's tick, and nothing already running", () => {
    expect(restoreReady({ info: info(), agreed: true, running: false })).toBe(true);
    expect(restoreReady({ info: undefined, agreed: true, running: false })).toBe(false);
    expect(restoreReady({ info: info(), agreed: false, running: false })).toBe(false);
    expect(restoreReady({ info: info(), agreed: true, running: true })).toBe(false);
    expect(restoreReady({ agreed: false, running: false })).toBe(false);
  });
});
