import { z } from "zod";
import { GitHubError, type GitHubConnection } from "../core/github";
import type { LocalWorkspace } from "../core/workspace";
import { SecretsLockedError } from "../core/secrets";

/** What the dashboard asks of the GitHub connection the workspace holds (src/core/github.ts). */
export type DashboardGitHub = Pick<GitHubConnection, "status" | "connect" | "connectFromComputer" | "poll" | "disconnect" | "repositories">;

const emptySchema = z.object({}).strict();
const connectSchema = z.object({ clientId: z.string().trim().max(80).optional(), appLink: z.string().trim().max(200).optional() }).strict();
const analyzeSchema = z.object({ repository: z.string().min(3).max(200) }).strict();

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  github?: DashboardGitHub;
  analyze?: LocalWorkspace["analyzeRepository"];
  audit?: LocalWorkspace["auditPublicRepository"];
  /** Reads the request's JSON body, after the local mutation guard (X-OmniWarrant-Client and application/json). */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
  /** Lets this request outlast the server's idle timeout: a download takes as long as the repository is large. */
  longRunning: () => void;
}

/**
 * The GitHub page's routes. `GET /api/github` looks at this machine only. Everything that reaches GitHub is a POST the
 * person's click makes: connect, computer (the login Git saved on this computer), poll (while a code waits), repositories, analyze (their own repository) and audit (a
 * public one, named by its link). No route returns a token.
 * Returns undefined when the path is not one of these.
 */
export async function githubRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, github, json } = context;
  if (path !== "/api/github" && !path.startsWith("/api/github/")) return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  if (!github) return refuse(404, "GitHub is not available here.");
  const empty = async () => emptySchema.safeParse(await context.body(request)).success;
  try {
    if (path === "/api/github") return method === "GET" ? json({ github: await github.status() }) : refuse(405, "Method not allowed.");
    if (path === "/api/github/connection") {
      if (method !== "DELETE") return refuse(405, "Method not allowed.");
      return await empty() ? json({ github: await github.disconnect() }) : refuse(400, "Disconnecting expects an empty JSON object.");
    }
    if (!["/api/github/connect", "/api/github/connect/poll", "/api/github/computer", "/api/github/repositories", "/api/github/analyze", "/api/github/audit"].includes(path)) return refuse(404, "API route not found.");
    if (method !== "POST") return refuse(405, "Method not allowed.");
    if (path === "/api/github/connect") {
      const input = connectSchema.safeParse(await context.body(request));
      return input.success ? json({ github: await github.connect(input.data) }) : refuse(400, "Connecting expects, at most, a client ID and an app link.");
    }
    if (path === "/api/github/analyze") {
      const input = analyzeSchema.safeParse(await context.body(request));
      if (!input.success) return refuse(400, "Name the repository as owner/name.");
      if (!context.analyze) return refuse(404, "GitHub is not available here.");
      context.longRunning();
      return json({ scan: await context.analyze(input.data.repository) }, 202);
    }
    if (path === "/api/github/audit") {
      if (!context.audit) return refuse(404, "GitHub is not available here.");
      const input = await context.body(request);
      context.longRunning();
      // The workspace accepts a link to a repository on github.com and nothing else.
      return json({ scan: await context.audit(input) }, 202);
    }
    if (!await empty()) return refuse(400, "This request expects an empty JSON object.");
    if (path === "/api/github/repositories") return json(await github.repositories());
    if (path === "/api/github/computer") return json({ github: await github.connectFromComputer() });
    return json({ github: await github.poll() });
  } catch (error) {
    // Both carry only OmniWarrant's own sentences.
    if (error instanceof GitHubError) return refuse(error.status, error.message);
    if (error instanceof SecretsLockedError) return refuse(409, error.message);
    throw error;
  }
}
