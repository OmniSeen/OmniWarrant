import { readJsonLimited } from "./bounded-json";

/*
 * A provider that refuses a request because it is longer than the model's context window. The Assistant answers it by asking
 * again with less of the conversation (src/core/chats.ts). The providers raise this only when the refusal says so in its own
 * fixed fields; what the body held is never kept, shown or put in the message, because a provider's error can quote the request.
 */

export class ContextOverflowError extends Error {
  constructor(label: string) {
    super(`${label} refused the request because it is longer than the model's context window.`);
    this.name = "ContextOverflowError";
  }
}

/** The ways providers word it: OpenAI and the endpoints that copy it, Anthropic, and the servers that run open models. */
const TOO_LONG = /(?:prompt|input|request|messages?) (?:is |was |are )?too (?:long|large)|context[ _-]?(?:length|window)|too many tokens|maximum (?:context|number of tokens)/i;

/** Whether the body of a refused request says the request was too long. Only the error's code, type and message are looked at. */
export function saysTooLong(body: unknown): boolean {
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  if (!error || typeof error !== "object") return false;
  const { code, type, message } = error as { code?: unknown; type?: unknown; message?: unknown };
  if (code === "context_length_exceeded" || type === "context_length_exceeded" || type === "request_too_large") return true;
  return typeof message === "string" && TOO_LONG.test(message.slice(0, 2000));
}

/**
 * Called with a response the provider refused: throws ContextOverflowError when it says the request was too long, and otherwise
 * returns, so that the caller goes on to its own error. The read of the body is bounded. A body that cannot be read says nothing.
 */
export async function throwIfTooLong(response: Response, label: string): Promise<void> {
  if (response.status === 413) {
    await response.body?.cancel().catch(() => {});
    throw new ContextOverflowError(label);
  }
  if (response.status !== 400 && response.status !== 422) return;
  const body = await readJsonLimited(response, 1024 * 1024, label).catch(() => null);
  if (saysTooLong(body)) throw new ContextOverflowError(label);
}
