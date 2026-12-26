import { z } from "zod";
import { msg } from "./i18n-mark";

/**
 * How OmniWarrant starts each local practice lab (src/core/labs.ts) and what the page and the server say to each other. The recipes
 * are data, never shell lines, and the page only ever names a lab. Ports are [port on 127.0.0.1, port in the container].
 */
export type LabRecipe =
  /** One published image. */
  | { kind: "image"; image: string; ports: readonly (readonly [number, number])[]; env?: Record<string, string> }
  /** The project's repository, built from its own Dockerfile inside Docker. */
  | { kind: "dockerfile"; repository: string; ports: readonly (readonly [number, number])[] }
  /** The project's repository and its compose file. */
  | { kind: "compose"; repository: string; folder?: string; file?: string; pull?: true; build?: true; compatibility?: true;
      /** Folders of the repository that must exist before it starts. */
      folders?: readonly string[];
      /** A command run once inside one of its containers before it starts. */
      setup?: { service: string; command: readonly string[] } }
  | { kind: "unavailable"; reason: string };

const image = (name: string, ports: [number, number][], env?: Record<string, string>): LabRecipe => ({ kind: "image", image: name, ports, ...(env ? { env } : {}) });
const compose = (repository: string, more: Omit<Extract<LabRecipe, { kind: "compose" }>, "kind" | "repository"> = {}): LabRecipe => ({ kind: "compose", repository, ...more });

export const LAB_RECIPES: Readonly<Record<string, LabRecipe>> = {
  "dvwa": compose("digininja/DVWA"),
  "juice-shop": image("bkimminich/juice-shop", [[3000, 3000]]),
  "webgoat": image("webgoat/webgoat", [[8080, 8080], [9090, 9090]]),
  "mutillidae": compose("webpwnized/mutillidae-docker", { file: ".build/docker-compose.yml", build: true }),
  "crapi": compose("OWASP/crAPI", { folder: "deploy/docker", pull: true, compatibility: true }),
  "vampi": image("erev0s/vampi:latest", [[5000, 5000]]),
  "dvga": image("dolevf/dvga", [[5013, 5013]], { WEB_HOST: "0.0.0.0" }),
  "dvws-node": compose("snoopysecurity/dvws-node", { build: true }),
  "vapi": compose("roottusk/vapi", { build: true }),
  "nodegoat": compose("OWASP/NodeGoat", { build: true }),
  "dvna": image("appsecco/dvna:sqlite", [[9090, 9090]]),
  "wackopicko": image("adamdoupe/wackopicko", [[8080, 80]]),
  "wrongsecrets": image("jeroenwillemsen/wrongsecrets:latest-no-vault", [[8080, 8080], [8090, 8090]]),
  "bwapp": image("raesene/bwapp", [[8081, 80]]),
  "xvwa": image("santosomar/xvwa", [[8082, 80]]),
  "security-shepherd": { kind: "unavailable", reason: msg("It has to be built with Maven first, which OmniWarrant does not do.") },
  "hackazon": image("ianwijaya/hackazon", [[8083, 80]]),
  "vulnerableapp": compose("SasanLabs/VulnerableApp", { pull: true }),
  "dv-restaurant": compose("theowni/Damn-Vulnerable-RESTaurant-API-Game", { folders: ["postgres_data"] }),
  "brokencrystals-local": compose("NeuraLegion/brokencrystals", { file: "compose.local.yml" }),
  "vuln-bank": compose("Commando-X/vuln-bank", { build: true }),
  "pygoat": compose("adeyosemanputra/pygoat"),
  "railsgoat": compose("OWASP/railsgoat", { build: true, setup: { service: "web", command: ["rails", "db:setup"] } }),
  "wavsep": { kind: "dockerfile", repository: "zaproxy/wavsep", ports: [[8080, 8080], [3306, 3306]] },
  "dsvw": { kind: "dockerfile", repository: "stamparm/DSVW", ports: [[65412, 65412]] },
  "javaspringvulny": compose("kaakaww/javaspringvulny", { build: true }),
  "hypejab": compose("ricekot/hypejab"),
};

export const LAB_NO_GIT = msg("Git is not installed on this computer, or is not on the PATH. Install Git, restart OmniWarrant, then press Start again.");
export const LAB_BUSY = msg("This lab is already starting or stopping.");
export const LAB_DOWNLOAD_FAILED = msg("The lab's repository could not be downloaded. Check your connection and the free disk space, then try again.");
export const LAB_ENDED = msg("The lab's containers stopped by themselves.");

export const LAB_FAILED = msg("Docker could not start the lab.");
export const LAB_NOT_REMOVED = msg("Docker could not remove the lab's containers.");

export const labRequestSchema = z.object({ id: z.string().refine(id => Object.hasOwn(LAB_RECIPES, id)) }).strict();

export type LabStatus = "stopped" | "starting" | "running" | "stopping" | "error" | "unavailable";
export interface LabView {
  id: string;
  status: LabStatus;
  /** Why it failed, and the last lines Docker wrote. */
  error?: string;
  log?: string;
}
export interface LabsResponse { labs: LabView[] }
