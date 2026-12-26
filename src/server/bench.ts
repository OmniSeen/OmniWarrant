import { z } from "zod";
import { BenchError, type BenchService } from "../harnesses/pentest/bench/service";
import { benchCheckSchema, benchDownloadSchema, benchStartSchema } from "../shared/bench";

/** What the dashboard asks of the benchmark the workspace holds (src/harnesses/pentest/bench/service.ts). */
export type DashboardBench = Pick<BenchService, "state" | "check" | "start" | "stop" | "download" | "cancelDownload" | "removeDownload">;

const emptySchema = z.object({}).strict();

interface RouteContext {
  path: string;
  method: string;
  request: Request;
  bench?: DashboardBench;
  /** Reads the request's JSON body, after the local mutation guard (X-OmniWarrant-Client and application/json). */
  body: (request: Request) => Promise<unknown>;
  json: (value: unknown, status?: number) => Response;
}

/**
 * The Benchmarks page's routes. `GET /api/bench` reads the running benchmark and the earlier results; `check` looks at this machine
 * only. A benchmark starts only from `start`, whose body carries the consent dialog's answer. Returns undefined when the path is not
 * one of these.
 */
export async function benchRoute(context: RouteContext): Promise<Response | undefined> {
  const { path, method, request, bench, json } = context;
  if (path !== "/api/bench" && !path.startsWith("/api/bench/")) return undefined;
  const refuse = (status: number, message: string) => json({ error: message }, status);
  if (!bench) return refuse(404, "Benchmarks are not available in this install.");
  try {
    if (path === "/api/bench") return method === "GET" ? json({ bench: await bench.state() }) : refuse(405, "Method not allowed.");
    const downloads = { "/api/bench/download": "download", "/api/bench/download/cancel": "cancelDownload", "/api/bench/download/remove": "removeDownload" } as const;
    if (Object.hasOwn(downloads, path)) {
      if (method !== "POST") return refuse(405, "Method not allowed.");
      const input = benchDownloadSchema.safeParse(await context.body(request));
      if (!input.success) return refuse(400, "Changing challenges expects the suite, and nothing else.");
      return json({ bench: await bench[downloads[path as keyof typeof downloads]](input.data.suite) }, 202);
    }
    if (!["/api/bench/check", "/api/bench/start", "/api/bench/stop"].includes(path)) return refuse(404, "API route not found.");
    if (method !== "POST") return refuse(405, "Method not allowed.");
    const body = await context.body(request);
    if (path === "/api/bench/check") {
      const input = benchCheckSchema.safeParse(body);
      return input.success ? json({ check: await bench.check(input.data.directory, input.data.suite) }) : refuse(400, "Checking expects, at most, the challenges folder.");
    }
    if (path === "/api/bench/start") {
      const input = benchStartSchema.safeParse(body);
      if (input.success) return json({ bench: await bench.start(input.data) }, 202);
      const issue = input.error.issues[0];
      const field = issue?.path.join(".");
      return refuse(400, issue ? `${field ? `${field}: ` : ""}${issue.message}` : "Invalid benchmark request.");
    }
    if (!emptySchema.safeParse(body).success) return refuse(400, "Stopping a benchmark expects an empty JSON object.");
    return json({ bench: await bench.stop() }, 202);
  } catch (error) {
    if (error instanceof BenchError) return refuse(error.status, error.message);
    throw error;
  }
}
