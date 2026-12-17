import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "./http-error.ts";

const HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "media-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};

export function addSecurityHeaders(reply: FastifyReply): FastifyReply {
  return reply.headers(HEADERS);
}

function checkPost({ headers }: FastifyRequest): void {
  // A browser names the page that sends a POST. A program on this computer, such as curl, has no page to name.
  if (headers.origin !== undefined && headers.origin !== `http://${headers.host}`) {
    throw new HttpError(403, "This page may not send commands to the API");
  }
  // Another site's form can send the other types without asking first.
  if (headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "The content type must be application/json");
  }
}

/**
 * Lets only this computer's own page and programs in. The Host check matters although the API listens on 127.0.0.1: a
 * site can point its own name there, and a browser would then treat the API as a part of that site.
 */
export function guard(app: FastifyInstance, port: number): void {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  app.addHook("onRequest", async (request, reply) => {
    addSecurityHeaders(reply);
    if (!hosts.includes(request.headers.host ?? "")) {
      throw new HttpError(403, `The API answers only to ${hosts.join(" and ")}`);
    }
    if (request.method === "POST") checkPost(request);
  });
}
