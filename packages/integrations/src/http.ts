import { InfraError } from "./types.ts";

export const HTTP_TIMEOUT_MS = 30_000;
const RATE_LIMIT = /rate limit|abuse detection/i;

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
  fetch?: Fetch;
}

/** A fetch that gives up after a while, and when the crew is stopped. */
export function limitedFetch({ timeoutMs = HTTP_TIMEOUT_MS, signal, fetch = globalThis.fetch }: HttpOptions): Fetch {
  return (input, init) => {
    const limits = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
    return fetch(input, { ...init, signal: AbortSignal.any(limits) });
  };
}

/** What a service answered instead of doing what it was asked. */
export interface Refusal {
  /** What was asked, as in "GitHub could not <...>". */
  task: string;
  status: number;
  text: string;
  headers: Headers;
}

/** The setting with the token, and the permission that it needs for the task. */
export interface Access {
  tokenName: string;
  permission: string;
  /** Removed from what the service says, as errors are stored and shown. */
  token: string;
}

export const withoutToken = (text: string, token: string) => (token === "" ? text : text.replaceAll(token, "[redacted]"));

function isTemporary({ status, text, headers }: Refusal): boolean {
  if (status === 429 || status >= 500) return true;
  const isLimit = headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after") || RATE_LIMIT.test(text);
  return status === 403 && isLimit;
}

function hintFor(status: number, { tokenName, permission }: Access): string {
  if (status === 401) return `. Is ${tokenName} right and not expired? It needs the permission "${permission}"`;
  return status === 403 ? `. The permission "${permission}" is probably missing from ${tokenName}` : "";
}

/** An InfraError if a later try may succeed. Otherwise an error that says what is probably wrong. */
export function httpError(refusal: Refusal, access: Access): Error {
  const { task, status, text } = refusal;
  const reason = text && `: ${withoutToken(text, access.token)}`;
  const message = `${task} failed with status ${status}${reason}`;
  return isTemporary(refusal) ? new InfraError(message) : new Error(`${message}${hintFor(status, access)}`);
}
