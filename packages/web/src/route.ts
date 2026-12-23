import { useSyncExternalStore } from "react";

export type Route =
  | { name: "centre" }
  | { name: "finding"; repo: string; key: string }
  | { name: "report"; shiftId: string }
  | { name: "setup" }
  | { name: "integrations" }
  | { name: "missing"; path: string };

function decoded(parts: string[]): string[] | undefined {
  try {
    return parts.map((part) => decodeURIComponent(part));
  } catch {
    return undefined;
  }
}

/** The screen for an address: /, /findings/<repo>/<key>, /report/<shift>, /setup or /integrations. */
export function parseRoute(path: string): Route {
  if (path === "/" || path === "") return { name: "centre" };
  if (path === "/setup") return { name: "setup" };
  if (path === "/integrations") return { name: "integrations" };
  const [, screen, ...rest] = path.split("/");
  const parts = decoded(rest);
  if (screen === "findings" && parts?.length === 2 && parts.every(Boolean)) {
    return { name: "finding", repo: parts[0] ?? "", key: parts[1] ?? "" };
  }
  if (screen === "report" && parts?.length === 1 && parts[0]) return { name: "report", shiftId: parts[0] };
  return { name: "missing", path };
}

export function findingHref(repo: string, key: string): string {
  return `/findings/${encodeURIComponent(repo)}/${encodeURIComponent(key)}`;
}

export function reportHref(shiftId: string): string {
  return `/report/${encodeURIComponent(shiftId)}`;
}

export function navigate(href: string): void {
  history.pushState(null, "", href);
  dispatchEvent(new PopStateEvent("popstate"));
}

function subscribe(onChange: () => void): () => void {
  addEventListener("popstate", onChange);
  return () => removeEventListener("popstate", onChange);
}

const pathname = (): string => location.pathname;

/** The path of the address bar, which follows the back and forward buttons. */
export function usePath(): string {
  return useSyncExternalStore(subscribe, pathname);
}
