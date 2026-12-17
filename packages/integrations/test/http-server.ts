import { once } from "node:events";
import { type IncomingMessage, createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Request {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  authorization: string | undefined;
}

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Ends the connection without an answer. */
  hangUp?: boolean;
  /** Never answers. */
  hang?: boolean;
}

export type Answer = (request: Request) => Reply | undefined;

export interface HttpServer {
  url: string;
  requests: Request[];
  /** Answers instead of the normal handler where it gives a reply. */
  override: Answer;
  close(): Promise<void>;
}

async function read(request: IncomingMessage, url: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  const { pathname, searchParams } = new URL(request.url ?? "/", url);
  return {
    method: request.method ?? "GET",
    path: decodeURIComponent(pathname),
    query: searchParams,
    body: text ? JSON.parse(text) : undefined,
    authorization: request.headers.authorization,
  };
}

/** A local server that answers with JSON, and with 404 where the handler has no reply. */
export async function serve(handler: Answer): Promise<HttpServer> {
  const http = createServer();
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const server: HttpServer = {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    requests: [],
    override: () => undefined,
    async close() {
      http.closeAllConnections();
      http.close();
      await once(http, "close");
    },
  };
  http.on("request", (incoming, outgoing) => {
    void read(incoming, server.url).then((request) => {
      server.requests.push(request);
      const reply = server.override(request) ?? handler(request) ?? { status: 404, body: { message: "Not Found" } };
      if (reply.hang) return;
      if (reply.hangUp) {
        outgoing.destroy();
        return;
      }
      outgoing.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
      outgoing.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}));
    });
  });
  return server;
}
