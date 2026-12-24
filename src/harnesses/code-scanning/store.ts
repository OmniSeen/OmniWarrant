import { normalizeSavedOutcome } from "./outcome";
import { readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { z } from "zod";
import { reportSchema, triageSchema, type Report, type TriageMap } from "./types";
import { atomicJson, dataHome, isMissing, noteUnreadable, privateDirectory, processAlive, processLock, readRegular, regularDirectory, whileLocked } from "../../core/files";
import { stamp } from "../../core/migrations";
import { applyTriagePatch, type SeverityLevel, type TriagePatch } from "../../shared/triage";

const idSchema = z.string().regex(/^[a-zA-Z0-9-]+$/, "Invalid scan ID.");
export const projectId = (root: string): string => createHash("sha256").update(resolve(root)).digest("hex").slice(0, 32);
export class Store {
  readonly dir: string;
  readonly home: string;
  readonly root: string;
  constructor(root: string, home?: string) {
    this.root = resolve(root); this.home = dataHome(home);
    this.dir = join(this.home, "projects", projectId(this.root));
  }
  private async ensure() {
    await privateDirectory(this.home);
    await privateDirectory(join(this.home, "projects"));
    await privateDirectory(this.dir);
    await privateDirectory(join(this.dir, "scans"));
  }
  private async checkDirectories() {
    for (const path of [this.home, join(this.home, "projects"), this.dir, join(this.dir, "scans")]) await regularDirectory(path);
  }
  async lock(id?: string) {
    await this.ensure();
    return processLock(id ? join(this.dir, "scans", `${idSchema.parse(id)}.lock`) : join(this.dir, "scan.lock"));
  }
  async isRunning(id: string): Promise<boolean> {
    idSchema.parse(id);
    try { await this.checkDirectories(); return processAlive(Number((await readRegular(join(this.dir, "scans", `${id}.lock`))).split(":")[0])); }
    catch (error) { if (isMissing(error)) return false; throw error; }
  }
  async save(report: Report) {
    await this.ensure(); idSchema.parse(report.id);
    if (resolve(report.root) !== this.root) throw new Error("Report project does not match its store.");
    await atomicJson(join(this.dir, "project.json"), { root: this.root });
    await atomicJson(join(this.dir, "scans", `${report.id}.json`), stamp(reportSchema.parse(report)), { durable: report.state !== "running" });
  }
  async history(): Promise<Report[]> {
    let names: string[];
    try { await this.checkDirectories(); names = await readdir(join(this.dir, "scans")); }
    catch (error) { if (isMissing(error)) return []; throw error; }
    // A scan file that cannot be used (cut short, not a report, a report of another project's folder) is left out and said so once: one
    // damaged file must not take down the list of every scan of every project. The file is not touched.
    const reports = await Promise.all(names.filter(n => /^[a-zA-Z0-9-]+\.json$/.test(n)).map(async name => {
      const path = join(this.dir, "scans", name);
      try {
        const report = reportSchema.parse(JSON.parse(await readRegular(path)));
        if (resolve(report.root) !== this.root) throw new Error("Stored report has an invalid project root.");
        return normalizeSavedOutcome(report);
      } catch (error) {
        // A scan deleted since the folder was listed is not a damaged one.
        if (!isMissing(error)) noteUnreadable(this.home, path);
        return undefined;
      }
    }));
    return reports.filter((report): report is Report => !!report).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  async latest(id?: string): Promise<Report> {
    const reports = await this.history();
    const report = id ? reports.find(r => r.id === idSchema.parse(id)) : reports[0];
    if (!report) throw new Error(id ? `Scan ${id} not found.` : "No saved scans. Run omniwarrant scan first.");
    return report;
  }
  async triage(): Promise<TriageMap> {
    try { await this.checkDirectories(); return z.record(z.string(), triageSchema).parse(JSON.parse(await readRegular(join(this.dir, "triage.json")))); }
    catch (error) { if (isMissing(error)) return {}; throw error; }
  }
  /**
   * Applies one change to the triage of every finding named, in one write. It all happens or none of it does: a change that
   * cannot be applied to one of them (a risk accepted without a reason) is refused before anything is stored. `modelRated` holds
   * the rating the model gave each finding it knows, so that giving the owner's severity the model's own value takes it off.
   */
  async update(ids: string[], change: TriagePatch, modelRated: Readonly<Record<string, SeverityLevel>> = {}): Promise<TriageMap> {
    await this.ensure();
    // Two changes that arrive together take turns: each reads the triage inside the lock, so both land.
    return whileLocked(join(this.dir, "triage.lock"), async () => {
      const all = await this.triage();
      const now = new Date().toISOString();
      for (const id of ids) {
        if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error("Invalid finding ID.");
        all[id] = triageSchema.parse(applyTriagePatch(all[id], change, now, modelRated[id]));
      }
      await atomicJson(join(this.dir, "triage.json"), all, { durable: true }); return all;
    });
  }
}
export async function projectStores(home?: string): Promise<Store[]> {
  const base = dataHome(home), projects = join(base, "projects");
  let names: string[];
  try { await regularDirectory(base); await regularDirectory(projects); names = await readdir(projects); } catch (error) { if (isMissing(error)) return []; throw error; }
  const stores: Store[] = [];
  for (const name of names.filter(n => /^[a-f0-9]{32}$/.test(n))) {
    // A project whose folder or description cannot be used is left out and said so once; the other projects are listed as before.
    // The home and the projects folder were checked above, and a problem with them still stops everything.
    let where = join(projects, name);
    try {
      await regularDirectory(where);
      where = join(where, "project.json");
      const metadata = z.object({root: z.string().min(1)}).parse(JSON.parse(await readRegular(where)));
      if (projectId(metadata.root) !== name) throw new Error("Stored project metadata does not match its directory.");
      stores.push(new Store(metadata.root, base));
    } catch (error) { if (!isMissing(error)) noteUnreadable(base, where); }
  }
  return stores;
}
