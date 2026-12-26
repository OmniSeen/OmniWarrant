import type { CliRequest, CliRunner } from "./cli-process";
import { version } from "../../package.json" with { type: "json" };

/** Speaks to `codex app-server`: the handshake, one question, and the program is stopped on the answer. */
export async function askCodex(run: CliRunner, request: Omit<CliRequest, "command" | "args">, method: string, params?: object): Promise<unknown> {
  const line = (message: object) => `${JSON.stringify(message)}\n`;
  let answer: unknown;
  await run({
    ...request, command: "codex", args: ["app-server"],
    input: line({ id: 1, method: "initialize", params: { clientInfo: { name: "omniwarrant", title: "OmniWarrant", version } } }),
    converse(text) {
      let message: { id?: unknown; method?: unknown; result?: unknown; error?: unknown };
      try { message = JSON.parse(text); } catch { return undefined; }
      // A line with a method is the server's own notice or request, not an answer to ours.
      if (!message || message.method !== undefined) return undefined;
      if (message.id === 1) return message.error ? true : line({ method: "initialized" }) + line({ id: 2, method, ...(params ? { params } : {}) });
      if (message.id !== 2) return undefined;
      answer = message.result;
      return true;
    },
  });
  return answer;
}
