import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./http-error.ts";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const NOT_BUILT = "The API is running. The dashboard is not built yet. See /api/status for the state of the crew.\n";

/** Screens whose address ends with a name that may have a dot in it. */
const NAMED_SCREEN = /^\/(?:findings|report)\//;

/** The address of every plain file in the folder. Links are left out, because they can lead anywhere. */
function filesIn(dir: string): Map<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(
    files.map(({ parentPath, name }) => {
      const file = join(parentPath, name);
      return [`/${relative(dir, file).split(sep).join("/")}`, file];
    }),
  );
}

/**
 * Serves the built dashboard. An address is only looked up among the files that are there, so none can lead out of the
 * folder. One without an extension is a screen of the dashboard, which its page shows itself.
 */
export function serveWeb(app: FastifyInstance, dir: string | undefined): void {
  app.get("/*", async (request, reply) => {
    const path = decodeURIComponent(request.url.split("?")[0] ?? "/");
    const isPage = NAMED_SCREEN.test(path) || (extname(path) === "" && !path.startsWith("/api/"));
    if (dir === undefined || !existsSync(join(dir, "index.html"))) {
      if (path === "/") return reply.type("text/plain; charset=utf-8").send(NOT_BUILT);
    } else {
      const file = filesIn(dir).get(isPage ? "/index.html" : path);
      if (file !== undefined) return reply.type(TYPES[extname(file)] ?? "application/octet-stream").send(readFileSync(file));
    }
    throw new HttpError(404, `There is no GET ${path}`);
  });
}
