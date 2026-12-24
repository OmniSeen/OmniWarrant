/**
 * Backups of the data folder: what an archive holds, what it leaves out on purpose, and the words the command line and
 * Settings both use to say so. The behaviour is in src/core/backup.ts; this file only names, counts and words things, so
 * that the dashboard, the terminal and a test share one text.
 */

export const BACKUP_FOLDER = "backups";
export const ARCHIVE_SUFFIX = ".tar.gz";
/** A backup the person asked for. Rotation (`--keep`) counts these and nothing else. */
export const BACKUP_PREFIX = "omniwarrant-backup-";
/** The copy of the data a restore takes before it replaces anything. Rotation never deletes these. */
export const SAFETY_PREFIX = "omniwarrant-before-restore-";
/** Backups kept when nobody says how many. */
export const DEFAULT_KEEP = 10;
export const MAX_KEEP = 1000;

export type BackupKind = "backup" | "before-restore";

/** `omniwarrant-backup-20261220T101530Z.tar.gz`, or `...Z-2.tar.gz` for a second one in the same second. */
const NAME = /^(omniwarrant-backup|omniwarrant-before-restore)-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-(\d{1,3}))?\.tar\.gz$/;

export function backupFileName(kind: BackupKind, when: Date, sequence = 1): string {
  const stamp = when.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  return `${kind === "backup" ? BACKUP_PREFIX : SAFETY_PREFIX}${stamp}${sequence > 1 ? `-${sequence}` : ""}${ARCHIVE_SUFFIX}`;
}

/** What a file name says about an archive OmniWarrant made, or undefined when it is not one of its names. */
export function parseBackupName(name: string): { kind: BackupKind; createdAt: string; sequence: number } | undefined {
  const match = NAME.exec(name);
  if (!match) return undefined;
  const [, kind, year, month, day, hour, minute, second, sequence] = match;
  const createdAt = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const time = Date.parse(createdAt);
  if (Number.isNaN(time) || new Date(time).toISOString() !== createdAt) return undefined;
  return { kind: kind === "omniwarrant-backup" ? "backup" : "before-restore", createdAt, sequence: sequence ? Number(sequence) : 1 };
}

/** What an archive holds, counted. */
export interface BackupContents {
  scans: number;
  pentests: number;
  runs: number;
  chats: number;
  /** Every file in the archive. */
  files: number;
  /** Their size in bytes, before compression. */
  bytes: number;
}

/** Something in the data folder that the archive does not hold, by its path in the folder. */
export interface BackupSkip { path: string; reason: string }

/** What an archive says about itself. */
export interface BackupInfo {
  /** The archive's file name. */
  name: string;
  /** When it was made (ISO time). */
  createdAt: string;
  /** The OmniWarrant version that made it. */
  program: string;
  /** The data version of the files in it (src/core/migrations.ts). */
  dataVersion: number;
  contents: BackupContents;
  /** Pentests whose test accounts and header values are not in the archive. */
  testAccountsLeftOut: number;
  /** True for the copy a restore takes first: it keeps what a backup leaves out of the pentests, because it is what you go back to. */
  keepsTestAccounts: boolean;
  skipped: BackupSkip[];
}

/** One archive in a backup folder, from its name and size alone. Nothing in it has been read. */
export interface BackupEntry { name: string; kind: BackupKind; createdAt: string; bytes: number }
export interface BackupListing {
  /** The folder the dashboard keeps backups in. */
  directory: string;
  /** How many backups are kept when one is made from the dashboard. */
  keep: number;
  backups: BackupEntry[];
}

export interface BackupReport {
  info: BackupInfo;
  /** Where the archive is. */
  path: string;
  /** Its size on disk. */
  archiveBytes: number;
  /** Older backups removed to keep the newest `keep`. */
  pruned: string[];
}

export interface RestoreReport {
  restored: BackupInfo;
  /** The copy of the data that was there before: where to go back to. */
  safetyCopy?: { name: string; path: string };
  /** Files brought up to this version's data format after they were restored. */
  converted: number;
}

/* ── Words ── */

export const plural = (count: number, one: string, many = `${one}s`): string => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export function formatSize(bytes: number): string {
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(1)} GB`;
  if (bytes >= 2 ** 20) return `${(bytes / 2 ** 20).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "3 scans, 2 pentests (5 runs) and 4 chats: 123 files, 4.2 MB". */
export function describeContents(contents: BackupContents): string {
  const parts = [
    plural(contents.scans, "scan"),
    `${plural(contents.pentests, "pentest")}${contents.runs ? ` (${plural(contents.runs, "run")})` : ""}`,
    plural(contents.chats, "chat"),
  ];
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}: ${plural(contents.files, "file")}, ${formatSize(contents.bytes)}`;
}

/**
 * What a backup leaves out, and why. The promise of Settings > Data and of `omniwarrant backup --help`: none of it is ever in
 * an archive, and there is no option that puts it there. What is in the archive is chosen by name (src/core/backup.ts), so a
 * file this list does not mention is left out too.
 */
export const LEFT_OUT: readonly { what: string; why: string }[] = [
  { what: "Saved provider keys (credentials.json)", why: "A key stays on the machine that saved it. Enter it again on another machine." },
  { what: "Test-account passwords, one-time-code secrets and request-header values of pentests", why: "They are secrets. The pentests come back without their test accounts and headers: add them again." },
  { what: "Key files and account tokens (secret.key, account.json and the like)", why: "A key never travels with the data it opens, and an account token never leaves the machine." },
  { what: "Locks, logs, the record of outbound connections, temporary files, the dashboard's own state, this machine's encryption setting and earlier backups", why: "They belong to this machine and this moment, not to your data: the record of what left this machine is never rewound by a restore, and a restore never changes how this machine keeps its secrets." },
];

/** The same promise in one sentence, for a line under a button or after a command. */
export const LEFT_OUT_SENTENCE = "Saved provider keys, test-account passwords, header values, key files and account tokens are never put in a backup.";

/** What the person is told about what a backup holds: all of it is theirs, and some of it is sensitive. */
export const EVIDENCE_NOTE = "A backup holds everything you saved here: findings with the source they quote, chats, and the original records of pentest runs as the engine wrote them. Those can contain session cookies and tokens the tester picked up. Keep the archive private.";

/** What is true of anything encrypted and a backup of it: the key is never in the archive, so it has to be kept on its own. */
export const KEY_NOTE = "A backup never holds a key. Anything that is encrypted needs its key to be read, so keep a copy of the key somewhere safe, apart from the archive: an archive of encrypted data without its key cannot be used.";

/** What a restore does, said before it does it. `savedIn` is the folder the copy of what is here goes to. */
export function restoreWarning(savedIn?: string): string {
  return `Restoring replaces the scans, findings, pentests, chats and settings on this machine with the ones in the archive. Your saved provider keys stay as they are.${savedIn ? ` What is here now is saved first, in ${savedIn}, so that the restore can be undone.` : ""}`;
}

/** The line after a backup: where it is and that it was checked. */
export function backupSentence(report: BackupReport): string {
  return `Backed up ${describeContents(report.info.contents)}. The archive is ${formatSize(report.archiveBytes)}, readable by you only, and was read back and checked.`;
}

/** What a backup could not save, in a sentence; empty when it saved everything. */
export function skippedSentence(skipped: readonly BackupSkip[]): string {
  if (!skipped.length) return "";
  return `${plural(skipped.length, "file or folder was", "files or folders were")} left out (${[...new Set(skipped.map(item => item.reason))].join("; ")}).`;
}

/** "2026-12-20 10:15 UTC" from an ISO time. */
export const formatWhen = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** What to tell the person after a backup, a line at a time. `keep` is how many backups are kept, when the backup was rotated. */
export function backupLines(report: BackupReport, keep?: number): string[] {
  const { info } = report;
  const lines = [backupSentence(report)];
  if (info.testAccountsLeftOut) {
    lines.push(`${plural(info.testAccountsLeftOut, "pentest")} ${info.testAccountsLeftOut === 1 ? "comes" : "come"} back without ${info.testAccountsLeftOut === 1 ? "its" : "their"} test accounts and header values: add them again after a restore.`);
  }
  const skipped = skippedSentence(info.skipped);
  if (skipped) lines.push(skipped);
  if (report.pruned.length) lines.push(`Removed ${plural(report.pruned.length, "older backup")}${keep ? `; the newest ${keep} are kept` : ""}.`);
  return lines;
}

/** What a backup says about itself, before it is restored. */
export function previewLines(info: BackupInfo): string[] {
  const lines = [
    `${info.name} is an intact OmniWarrant backup: every file in it was read and checked.`,
    `Made ${formatWhen(info.createdAt)} by OmniWarrant ${info.program} (data version ${info.dataVersion}).`,
    `It holds ${describeContents(info.contents)}.`,
  ];
  if (info.keepsTestAccounts) lines.push("It is the copy a restore made of what was here, so it keeps the test accounts and header values of the pentests. Keep it private.");
  else if (info.testAccountsLeftOut) lines.push(`${plural(info.testAccountsLeftOut, "pentest")} in it ${info.testAccountsLeftOut === 1 ? "has" : "have"} no test accounts or header values: they were left out of the backup.`);
  const skipped = skippedSentence(info.skipped);
  if (skipped) lines.push(`When it was made, ${skipped}`);
  return lines;
}

/** What to tell the person after a restore. */
export function restoredLines(report: RestoreReport): string[] {
  const lines = [`Restored ${describeContents(report.restored.contents)} from ${report.restored.name}.`];
  if (report.converted) lines.push(`${plural(report.converted, "file")} ${report.converted === 1 ? "was" : "were"} brought up to this version's data format; a copy of each is kept beside it, ending in .bak.`);
  if (report.safetyCopy) lines.push(`What was here before is saved as ${report.safetyCopy.name}. Restoring that one goes back.`);
  lines.push("Saved provider keys were not changed. Nothing was started: a pentest still asks for its consent when it is run.");
  lines.push("If you encrypt saved secrets, check omniwarrant secrets status: the run traces in a backup keep the key they were sealed with, or are readable if they were saved before encryption was on.");
  return lines;
}

/** Whether the Restore button may be pressed: the archive was read through and is intact, the person ticked the box, and nothing is running. */
export function restoreReady(state: { info?: BackupInfo; agreed: boolean; running: boolean }): boolean {
  return !!state.info && state.agreed && !state.running;
}
