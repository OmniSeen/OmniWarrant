import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LOOPBACK, requireLocalDaemon, type ComposeConfig } from "../harnesses/pentest/bench/compose";
import { insideFolder, reaches } from "../harnesses/pentest/bench/full-access";
import { benchCloneArguments } from "../harnesses/pentest/bench/download";
import type { Docker } from "../harnesses/pentest/docker";
import { redactPatterns } from "../harnesses/pentest/redaction";
import { BENCH_FULL_ACCESS } from "../shared/bench";
import { LAB_BUSY, LAB_DOWNLOAD_FAILED, LAB_ENDED, LAB_FAILED, LAB_NOT_REMOVED, LAB_NO_GIT, LAB_RECIPES, type LabRecipe, type LabView } from "../shared/labs";
import { isOutboundRefusal } from "../shared/outbound";
import { atomicJson, privateDirectory } from "./files";
import { gitEnvironment, runGit, type GitRunner } from "./github";
import type { Outbound } from "./outbound";

/**
 * The local practice labs, started and stopped from the dashboard. A lab starts only when the person presses Start, from a fixed
 * recipe (shared/labs.ts). Every port is published on 127.0.0.1 only; a compose file that asks to reach this computer (privileged,
 * the Docker socket, the host's network, files outside the repository) is refused. Nothing of a repository runs on this computer:
 * it is built and run by Docker, in containers that carry the label `omniwarrant.lab`, which Stop removes.
 */

export const LAB_LABEL = "omniwarrant.lab";
const LONG_MS = 60 * 60_000;
const LOG_LINES = 15;
const projectOf = (id: string) => `omnilab-${id}`;

export class LabError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
/** A lab that asks for this computer: it is never run. */
export class LabUnavailable extends LabError {
  /** `detail` says which part of the compose file asks for it. */
  constructor(readonly detail: string) { super(409, BENCH_FULL_ACCESS); }
}

const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A folder of the repository: not one outside it, nor an address Docker would fetch. */
const inside = (folder: string, path: unknown): boolean => typeof path === "string" && !/^[a-z][a-z0-9+.-]+:\/\/|^git@/i.test(path) && insideFolder(folder, path);

/** What a lab's service may not ask for: what the bench refuses, and the other ways a compose file reaches this computer. */
function refused(service: Record<string, unknown>, folder: string): string | undefined {
  const problem = reaches(service, folder);
  if (problem) return problem;
  if (service.use_api_socket) return "asks for the Docker socket";
  if (service.provider) return "runs a program of this computer (provider)";
  if (service.gpus || list(service.device_cgroup_rules).length || service.credential_spec) return "asks for devices or accounts of this computer";
  if (service.cgroup === "host") return "asks for cgroup: host";
  if ([...list(service.post_start), ...list(service.pre_stop)].some(hook => record(hook)?.privileged === true)) return "runs a privileged command";
  const build = record(service.build);
  if (build) {
    if (!inside(folder, build.context)) return "builds from files outside its repository";
    if (Object.values(record(build.additional_contexts) ?? {}).some(value => !String(value).startsWith("docker-image://") && !inside(folder, value))) return "builds from files outside its repository";
    if (build.network === "host" || build.privileged === true || list(build.entitlements).length || list(build.ssh).length) return "asks for this computer while it is built";
  }
  return undefined;
}

/** The resolved compose file as this computer may run it: every port on 127.0.0.1, every container labelled. */
export function labCompose(config: unknown, folder: string, id: string): ComposeConfig {
  const whole = record(config), services = record(whole?.services);
  if (!whole || !services || !Object.keys(services).length) throw new LabError(409, "Docker Compose read no service in the lab's compose file.");
  for (const kind of ["networks", "volumes"] as const) {
    for (const item of Object.values(record(whole[kind]) ?? {})) {
      const entry = record(item);
      if (entry?.external) throw new LabUnavailable(`The lab uses ${kind} that exist outside it.`);
      // A named volume can be made of any folder of this computer through its driver's options.
      if (kind === "volumes" && (entry?.driver_opts || (entry?.driver && entry.driver !== "local"))) throw new LabUnavailable("The lab asks for a volume with its own driver options.");
      if (kind === "networks" && entry?.driver === "host") throw new LabUnavailable("The lab asks for this computer's network.");
    }
  }
  for (const kind of ["secrets", "configs"] as const) {
    for (const item of Object.values(record(whole[kind]) ?? {})) {
      const file = record(item)?.file;
      if (record(item)?.external || (file !== undefined && !inside(folder, file))) throw new LabUnavailable(`The lab reads ${kind} from outside its repository.`);
    }
  }
  const restricted: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(services)) {
    const service = record(value);
    if (!service) throw new LabUnavailable("The lab's compose file has a service that cannot be read.");
    const problem = refused(service, folder);
    if (problem) throw new LabUnavailable(`The service ${name.slice(0, 40)} ${problem}, which OmniWarrant does not run.`);
    const ports = list(service.ports).map(port => {
      const item = record(port);
      if (!item || !Number.isInteger(Number(item.target))) throw new LabUnavailable(`The service ${name.slice(0, 40)} has a port Docker Compose did not spell out.`);
      return { mode: "ingress", target: Number(item.target), protocol: typeof item.protocol === "string" ? item.protocol : "tcp", host_ip: LOOPBACK, ...(item.published ? { published: String(item.published) } : {}) };
    });
    restricted[name] = { ...service, ...(ports.length ? { ports } : {}), labels: { ...record(service.labels), [LAB_LABEL]: id } };
  }
  return { ...whole, services: restricted };
}

interface Job { status: "starting" | "stopping" | "started" | "error" | "unavailable"; cancelled?: boolean; error?: string; log?: string }

export interface LabServiceOptions {
  home: string;
  docker: Docker;
  outbound: Pick<Outbound, "require" | "handOver">;
  git?: GitRunner;
  env?: NodeJS.ProcessEnv;
}

const tail = (text: string): string => redactPatterns(text.split(/[\r\n]+/).filter(line => line.trim()).slice(-LOG_LINES).join("\n")).slice(-4000);

export class LabService {
  private readonly jobs = new Map<string, Job>();
  private readonly work = new Map<string, Promise<void>>();

  constructor(private readonly options: LabServiceOptions) {}

  private get root(): string { return join(this.options.home, "labs"); }
  private get env(): NodeJS.ProcessEnv { return this.options.env ?? process.env; }

  /** Every lab and what it is doing now. Docker is only asked which labelled containers run. */
  async list(): Promise<LabView[]> {
    const listed = await this.options.docker.exec(["ps", "--filter", `label=${LAB_LABEL}`, "--format", `{{.Label "${LAB_LABEL}"}}`], { timeoutMs: 15_000 }).catch(() => undefined);
    const running = new Set(listed?.code === 0 ? listed.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []);
    return Promise.all(Object.keys(LAB_RECIPES).map(async (id): Promise<LabView> => {
      const job = this.jobs.get(id), recipe = LAB_RECIPES[id]!;
      if (recipe.kind === "unavailable") return { id, status: "unavailable", error: recipe.reason };
      if (job?.status === "unavailable") return { id, status: "unavailable", ...(job.error ? { error: job.error } : {}), ...(job.log ? { log: job.log } : {}) };
      if (job?.status === "starting" || job?.status === "stopping") return { id, status: job.status };
      if (running.has(id)) return { id, status: "running" };
      if (job?.status === "started" && listed?.code === 0) this.jobs.set(id, { status: "error", error: LAB_ENDED, log: await this.logs(id) });
      const now = this.jobs.get(id);
      return now?.status === "error" ? { id, status: "error", ...(now.error ? { error: now.error } : {}), ...(now.log ? { log: now.log } : {}) } : { id, status: "stopped" };
    }));
  }

  private async logs(id: string): Promise<string> {
    const args = LAB_RECIPES[id]!.kind === "compose" ? ["compose", "--project-name", projectOf(id), "logs", "--no-color", "--tail", String(LOG_LINES)] : ["logs", "--tail", String(LOG_LINES), projectOf(id)];
    const result = await this.options.docker.exec(args, { timeoutMs: 30_000 }).catch(() => undefined);
    return result ? tail(`${result.stdout}\n${result.stderr}`) : "";
  }

  /** Answers once the refusals that need no download are past; the download, the build and the start go on behind. */
  async start(id: string): Promise<void> {
    const recipe = LAB_RECIPES[id];
    if (!recipe) throw new LabError(404, "Unknown lab.");
    if (recipe.kind === "unavailable") throw new LabError(409, recipe.reason);
    const now = this.jobs.get(id)?.status;
    if (now === "starting" || now === "stopping") throw new LabError(409, LAB_BUSY);
    const job: Job = { status: "starting" };
    this.jobs.set(id, job);
    try {
      await requireLocalDaemon(this.options.docker, this.env).catch((error: Error) => { throw new LabError(409, error.message); });
      const cloned = recipe.kind !== "image" && !await lstat(join(this.root, id)).then(() => true, () => false);
      await this.permit(async () => {
        if (cloned) await this.options.outbound.require("lab-download", { host: "github.com", via: "app" });
        await this.options.outbound.require("lab-download", { host: "docker", via: "docker" });
      });
      if (cloned && (await this.git(["--version"], this.options.home).catch(() => undefined))?.exitCode !== 0) throw new LabError(409, LAB_NO_GIT);
    } catch (error) {
      this.jobs.delete(id);
      throw error;
    }
    this.work.set(id, this.run(id, recipe, job));
  }

  /** Waits for what `start` left running (tests, and the end of the program). */
  async settled(): Promise<void> { await Promise.all(this.work.values()); }

  private git(args: string[], cwd: string, signal = AbortSignal.timeout(30_000)) {
    const env = gitEnvironment(this.env, undefined, cwd, join(cwd, "gitconfig"));
    return (this.options.git ?? runGit)({ args, env, cwd, signal });
  }

  private async docker(args: string[], timeoutMs = LONG_MS): Promise<string> {
    const result = await this.options.docker.exec(args, { timeoutMs });
    if (result.code !== 0) throw new DockerFailed(tail(result.stderr || result.stdout));
    return result.stdout;
  }

  private async download(id: string, repository: string): Promise<string> {
    const folder = join(this.root, id);
    if (await lstat(folder).then(() => true, () => false)) return folder;
    const work = join(this.root, `.incoming-${randomBytes(8).toString("hex")}`), noHooks = join(work, "no-hooks"), tree = join(work, "tree");
    try {
      await privateDirectory(work);
      await mkdir(noHooks);
      await writeFile(join(work, "gitconfig"), "", { mode: 0o600 });
      await this.options.outbound.handOver("lab-download", { host: "github.com", via: "cli" });
      const result = await this.git(benchCloneArguments(`https://github.com/${repository}.git`, noHooks, tree), work, AbortSignal.timeout(LONG_MS)).catch(() => undefined);
      if (result?.exitCode !== 0) throw new LabError(502, LAB_DOWNLOAD_FAILED);
      await rm(join(tree, ".git"), { recursive: true, force: true, maxRetries: 3 });
      await rename(tree, folder);
      return folder;
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  private async run(id: string, recipe: Exclude<LabRecipe, { kind: "unavailable" }>, job: Job): Promise<void> {
    const name = projectOf(id);
    const step = () => { if (job.cancelled) throw new Cancelled(); };
    try {
      await privateDirectory(this.options.home);
      await privateDirectory(this.root);
      const repository = recipe.kind === "image" ? "" : await this.download(id, recipe.repository);
      step();
      await this.options.outbound.handOver("lab-download", { host: "docker", via: "docker" });
      if (recipe.kind === "compose") await this.compose(id, recipe, repository, step);
      else {
        const image = recipe.kind === "image" ? recipe.image : name;
        if (recipe.kind === "dockerfile") await this.docker(["build", "--tag", name, repository]);
        step();
        await this.options.docker.exec(["rm", "--force", name], { timeoutMs: 60_000 });
        const env = Object.entries(recipe.kind === "image" ? recipe.env ?? {} : {}).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
        const ports = recipe.ports.flatMap(([host, container]) => ["--publish", `${LOOPBACK}:${host}:${container}`]);
        await this.docker(["run", "--detach", "--name", name, "--label", `${LAB_LABEL}=${id}`, ...ports, ...env, image]);
      }
      step();
      job.status = "started";
    } catch (error) {
      // What was started is removed; a lab the person stopped meanwhile is not a failure.
      const problem = await this.remove(id).then(() => "", () => "");
      if (error instanceof Cancelled) { this.jobs.delete(id); return; }
      const log = error instanceof DockerFailed ? error.log : error instanceof LabUnavailable ? error.detail : problem;
      const message = error instanceof LabError || isOutboundRefusal(error) ? error.message : LAB_FAILED;
      this.jobs.set(id, error instanceof LabUnavailable ? { status: "unavailable", error: message, ...(log ? { log } : {}) } : { status: "error", error: message, ...(log ? { log } : {}) });
    } finally {
      this.work.delete(id);
    }
  }

  private async compose(id: string, recipe: Extract<LabRecipe, { kind: "compose" }>, repository: string, step: () => void): Promise<void> {
    const folder = join(repository, recipe.folder ?? "");
    for (const extra of recipe.folders ?? []) await mkdir(join(folder, extra), { recursive: true });
    const base = ["compose", "--project-name", projectOf(id), "--project-directory", folder];
    const read = await this.docker([...base, ...(recipe.file ? ["--file", join(folder, recipe.file)] : []), "config", "--format", "json"], 120_000);
    let parsed: unknown;
    try { parsed = JSON.parse(read); } catch { throw new LabError(409, "Docker Compose's reading of the compose file could not be parsed."); }
    const run = join(this.root, ".run");
    await privateDirectory(run);
    const resolved = join(run, `${id}.json`);
    await atomicJson(resolved, labCompose(parsed, repository, id));
    const compose = [...base, "--file", resolved, ...(recipe.compatibility ? ["--compatibility"] : [])];
    step();
    if (recipe.pull) await this.docker([...compose, "pull"]);
    step();
    if (recipe.build) await this.docker([...compose, "build"]);
    step();
    if (recipe.setup) await this.docker([...compose, "run", "--rm", recipe.setup.service, ...recipe.setup.command]);
    step();
    await this.docker([...compose, "up", "--detach"]);
  }

  private async remove(id: string): Promise<void> {
    const recipe = LAB_RECIPES[id]!;
    if (recipe.kind === "compose") await this.docker(["compose", "--project-name", projectOf(id), "down", "--volumes", "--remove-orphans", "--timeout", "10"], 300_000);
    else await this.docker(["rm", "--force", projectOf(id)], 120_000).catch(error => { if (!(error instanceof DockerFailed && /no such container/i.test(error.log))) throw error; });
  }

  /** Removes the lab's containers. While it is starting, it ends after the step in progress. */
  async stop(id: string): Promise<void> {
    if (!LAB_RECIPES[id]) throw new LabError(404, "Unknown lab.");
    const job = this.jobs.get(id);
    if (job?.status === "starting") { job.cancelled = true; return; }
    if (job?.status === "stopping") throw new LabError(409, LAB_BUSY);
    this.jobs.set(id, { status: "stopping" });
    try {
      await this.remove(id);
      this.jobs.delete(id);
    } catch (error) {
      this.jobs.set(id, { status: "error", error: LAB_NOT_REMOVED, ...(error instanceof DockerFailed ? { log: error.log } : {}) });
    }
  }

  private async permit(check: () => Promise<void>): Promise<void> {
    try { await check(); }
    catch (error) {
      if (isOutboundRefusal(error)) throw new LabError(409, error.message);
      throw error;
    }
  }
}

class DockerFailed extends Error {
  constructor(readonly log: string) { super("Docker failed."); }
}
class Cancelled extends Error {}
