import type { Integrations, SetupCheck } from "@dcd/contracts";
import type { CrewConfig } from "@dcd/crew";
import type { RepoConfig } from "@dcd/integrations";
import { type Store, createRedactor } from "@dcd/store";
import { type FastifyError, type FastifyInstance, type FastifyReply, fastify } from "fastify";
import { HttpError } from "./http-error.ts";
import { addRoutes } from "./routes.ts";
import { addSecurityHeaders, guard } from "./security.ts";
import { type SettingsOptions, addSettingsRoutes } from "./settings.ts";
import { serveWeb } from "./web.ts";

const LOOPBACK = "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;
const BROKEN = "Something went wrong in the API. Its terminal says what";

/** Work that reaches past the store: the setup check, and sharing a report. Without them, those routes answer 503. */
export interface ApiServices {
  checkSetup: () => Promise<SetupCheck["items"]>;
  integrations: () => Promise<Integrations>;
  /** Makes the shift's voice note and says where it is. */
  voiceNote: (shiftId: string) => Promise<string>;
  /** One sentence of the shift's report read aloud, as a WAV. Nothing is saved. */
  speak: (shiftId: string, line: number) => Promise<Uint8Array>;
  /** Posts the shift's report to Discord and names the files sent with it. */
  postToDiscord: (shiftId: string) => Promise<string[]>;
}

export interface ApiOptions {
  store: Store;
  /** For the caps that use is shown against. */
  config: CrewConfig;
  /** Reads the list of repositories. Called for each request, so a changed list counts at once. */
  repos: () => RepoConfig[];
  /** The port that the API is reached on, which the Host header must name. */
  port: number;
  /** The store holds a run with fakes. */
  fakes?: boolean;
  /** The folder of the built dashboard. It may be missing. */
  webDir?: string;
  now?: () => Date;
  /** Removes secrets from everything that leaves the API, and from its log. */
  clean?: (text: string) => string;
  log?: (line: string) => void;
  /** The wait between two looks for new events, for the event stream. */
  pollMs?: number;
  /** The longest silence of an event stream. */
  heartbeatMs?: number;
  services?: ApiServices;
  /** Where the dashboard may save the model, its key and the GitHub token. Without it, saving answers 503. */
  settings?: SettingsOptions;
}

function sendError(reply: FastifyReply, error: FastifyError | HttpError, log: (line: string) => void): void {
  const { statusCode = 500, message } = error;
  const extra = error instanceof HttpError ? error.extra : {};
  if (statusCode < 500 || error instanceof HttpError) {
    void reply.code(statusCode).send({ error: message, ...extra });
    return;
  }
  log(`The API failed: ${error.stack ?? message}`);
  void reply.code(500).send({ error: BROKEN });
}

/** Makes the API without listening. It has no agent logic, and never writes an event. */
export function createApi(options: ApiOptions): FastifyInstance {
  const { port, webDir, now = () => new Date(), clean = createRedactor(), log: write = console.error } = options;
  const log = (line: string) => write(clean(line));
  const closing = new AbortController();
  const app = fastify({
    bodyLimit: MAX_BODY_BYTES,
    // Called for an address that cannot be read, before any hook.
    frameworkErrors: (_error, _request, reply) => {
      void addSecurityHeaders(reply).code(400).send({ error: "This is not a valid address" });
    },
  });
  guard(app, port);
  app.addHook("onSend", async (_request, _reply, payload) => (typeof payload === "string" ? clean(payload) : payload));
  app.addHook("preClose", (done) => {
    closing.abort();
    done();
  });
  app.setErrorHandler<FastifyError | HttpError>((error, _request, reply) => sendError(reply, error, log));
  app.setNotFoundHandler(({ method, url }, reply) => {
    void reply.code(404).send({ error: `There is no ${method} ${url}` });
  });
  addRoutes(app, { ...options, now, clean, closing: closing.signal });
  addSettingsRoutes(app, options.settings);
  serveWeb(app, webDir);
  return app;
}

/** Makes the API and listens, on this computer only. */
export async function startApi(options: ApiOptions): Promise<FastifyInstance> {
  const app = createApi(options);
  await app.listen({ host: LOOPBACK, port: options.port });
  return app;
}
