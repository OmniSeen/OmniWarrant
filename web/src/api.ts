import { noteDemo } from "./demo-mode";
import { t, tServer } from "./i18n";
import { fill, msg } from "../../src/shared/i18n-mark";

/** The sentence for an answer that carries none. Kept in English in the error itself; errorMessage shows it in the page's language. */
const requestFailed = (status: number): string => fill(msg("Request failed ({status})."), { status });

/** A non-2xx dashboard API response; `status` is the HTTP status. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function request<T>(
  path: string,
  { timeoutMs = 30_000, ...options }: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(`/api${path}`, {
    ...options,
    signal: options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout,
    headers: {
      "Content-Type": "application/json",
      "X-OmniWarrant-Client": "dashboard",
      ...options.headers,
    },
    cache: "no-store",
  });
  noteDemo(response.headers);
  const payload: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      typeof payload.error === "string"
        ? payload.error
        : requestFailed(response.status);
    throw new ApiError(message, response.status);
  }
  if (payload === null || typeof payload !== "object") {
    throw new Error(
      msg("The local dashboard returned an invalid response. Please refresh and try again."),
    );
  }
  return payload as T;
}

/** The message of a refusal: the dashboard's own sentence when it sent one. */
async function refusal(response: Response): Promise<ApiError> {
  const payload: unknown = await response.json().catch(() => null);
  const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" ? payload.error : requestFailed(response.status);
  return new ApiError(message, response.status);
}

/** A text the dashboard serves (a Markdown report), read as it is. */
export async function requestText(path: string, { timeoutMs = 60_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(`/api${path}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { "X-OmniWarrant-Client": "dashboard" }, cache: "no-store" });
  noteDemo(response.headers);
  if (!response.ok) throw await refusal(response);
  return response.text();
}

/** A file the dashboard makes from a request (the Export window's), with what it says about it in its headers. */
export interface DownloadedFile { blob: Blob; disposition: string | null; findings: string | null; notes: string | null }

export async function requestFile(path: string, body: unknown, { timeoutMs = 120_000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<DownloadedFile> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(`/api${path}`, {
    method: "POST", body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: "no-store",
    headers: { "Content-Type": "application/json", "X-OmniWarrant-Client": "dashboard" },
  });
  noteDemo(response.headers);
  if (!response.ok) throw await refusal(response);
  return {
    blob: await response.blob(), disposition: response.headers.get("content-disposition"),
    findings: response.headers.get("x-omniwarrant-findings"), notes: response.headers.get("x-omniwarrant-export-notes"),
  };
}

/** Hands a file to the browser as a download. Nothing is sent anywhere: the file was made on this machine and is saved from memory. */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  // The browser has started reading the file by now; the address is no longer needed.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** What browsers say, in English, when the local server cannot be reached (Chromium, Firefox, Safari): found again by tServer. */
export const UNREACHABLE = [msg("Failed to fetch"), msg("NetworkError when attempting to fetch resource."), msg("Load failed")] as const;

/** A failure as a person reads it, in the page's language. */
export const errorMessage = (error: unknown): string =>
  error instanceof Error && error.name === "TimeoutError"
    ? t("The local dashboard did not respond in time. Check the current state before retrying.")
    : error instanceof Error
      ? tServer(error.message)
      : t("Something went wrong. Please try again.");
