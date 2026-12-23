import { Readable } from "node:stream";
import { DecisionRequest, EventsQuery, FindingQuery, FindingsQuery, StartRequest, StopRequest, StreamQuery, VoiceQuery } from "@dcd/contracts";
import { buildReport, decideUnit, decisionText } from "@dcd/crew";
import { type RepoConfig, heldOf } from "@dcd/integrations";
import type { FastifyInstance } from "fastify";
import { eventStream } from "./event-stream.ts";
import { HttpError, readInput } from "./http-error.ts";
import type { ApiOptions, ApiServices } from "./server.ts";
import { eventsView, findingView, findingsView, isCrewUp, repoView, statusView, unitView } from "./views.ts";

interface Keyed {
  Params: { key: string };
}

function listedRepos({ repos }: ApiOptions): RepoConfig[] {
  try {
    return repos();
  } catch (error) {
    throw new HttpError(503, error instanceof Error ? error.message : String(error));
  }
}

/** Stores the command in one go with the checks, so that two clicks cannot both pass them. Gives the answer. */
function askForShift(options: ApiOptions, body: unknown, now: Date): string {
  const { store, fakes = false } = options;
  const { repos, hours } = readInput(StartRequest, body);
  const configs = listedRepos(options);
  const listed = new Set(configs.map(({ repo }) => repo));
  const unlisted = repos.filter((repo) => !listed.has(repo));
  if (unlisted.length > 0) {
    throw new HttpError(400, `${unlisted.join(", ")} ${unlisted.length === 1 ? "is" : "are"} not listed in repos.json`);
  }
  const held = heldOf(configs, repos);
  if (held.length > 0) throw new HttpError(400, held.join(". "));
  store.transaction(() => {
    const active = store.activeShift();
    // The crew ends a shift whose time is over before it begins the next one.
    if (active && Date.parse(active.endsAt) > now.getTime()) throw new HttpError(409, "A shift is already running");
    if (store.commands().some(({ kind }) => kind === "start")) throw new HttpError(409, "A start already waits for the crew");
    store.enqueueCommand("start", { repos: [...new Set(repos)], hours });
  });
  if (isCrewUp(store, now)) return "The shift begins within seconds";
  const command = fakes ? "npm run crew -- --fakes" : "npm run crew";
  return `The crew is not running, so the shift begins when the crew starts. To start it, run: ${command}`;
}

function askForStop({ store }: ApiOptions, body: unknown, now: Date): string {
  readInput(StopRequest, body);
  store.transaction(() => {
    const waiting = store.commands().map(({ kind }) => kind);
    if (waiting.includes("stop")) return;
    if (!store.activeShift() && !waiting.includes("start")) throw new HttpError(409, "No shift is running");
    store.enqueueCommand("stop", {});
  });
  if (isCrewUp(store, now)) return "The shift ends once the current step has finished";
  return "The crew is not running, so the shift ends when the crew starts";
}

function decide({ store }: ApiOptions, key: string, body: unknown, now: Date): string {
  const { decision } = readInput(DecisionRequest, body);
  const result = decideUnit(store, key, decision, now);
  const text = decisionText(key, result);
  if (result.status === "applied") return text;
  if (result.status === "unknown") throw new HttpError(404, text);
  throw new HttpError(409, text, result.status === "already-decided" ? { current: result.current } : {});
}

export interface RouteContext extends ApiOptions {
  now: () => Date;
  clean: (text: string) => string;
  /** Aborted when the API shuts down. */
  closing: AbortSignal;
}

function addReads(app: FastifyInstance, context: RouteContext): void {
  const { store, config, now } = context;
  app.get("/api/status", () => statusView(context, now()));
  app.get("/api/repos", () => ({ items: listedRepos(context).map((each) => repoView(store, each)) }));
  app.get("/api/findings", ({ query }) => findingsView(store, readInput(FindingsQuery, query)));
  app.get<Keyed>("/api/findings/:key", ({ params, query }) => {
    return findingView(store, params.key, readInput(FindingQuery, query).repo);
  });
  app.get<Keyed>("/api/units/:key", ({ params }) => unitView(store, params.key));
  app.get("/api/events", ({ query }) => {
    const { after, limit } = readInput(EventsQuery, query);
    return eventsView(store, after, limit);
  });
  app.get<{ Params: { id: string } }>("/api/shifts/:id/report", ({ params: { id } }) => {
    if (!store.shift(id)) throw new HttpError(404, `There is no shift ${id}`);
    return buildReport(store, id, { config, now: now() });
  });
}

function addStream(app: FastifyInstance, context: RouteContext): void {
  const { store, clean, closing, pollMs, heartbeatMs } = context;
  app.get("/api/events/stream", (request, reply) => {
    // A browser that connects again repeats the old address, so what it says it has counts for more.
    const given = request.headers["last-event-id"] ?? readInput(StreamQuery, request.query).after;
    const { after } = readInput(StreamQuery, { after: given });
    const gone = new AbortController();
    reply.raw.once("close", () => gone.abort());
    const events = eventStream({
      store,
      after,
      clean,
      signal: AbortSignal.any([closing, gone.signal]),
      ...(pollMs !== undefined && { pollMs }),
      ...(heartbeatMs !== undefined && { heartbeatMs }),
    });
    // Kept open for another request, the connection would hold up a shutdown after the stream has ended.
    reply.header("connection", "close").type("text/event-stream; charset=utf-8");
    return reply.send(Readable.from(events));
  });
}

function addWrites(app: FastifyInstance, context: RouteContext): void {
  const { now } = context;
  app.post("/api/shift/start", ({ body }, reply) => reply.code(202).send({ message: askForShift(context, body, now()) }));
  app.post("/api/shift/stop", ({ body }, reply) => reply.code(202).send({ message: askForStop(context, body, now()) }));
  app.post<Keyed>("/api/units/:key/decision", ({ params, body }) => ({ message: decide(context, params.key, body, now()) }));
}

function servicesOf({ services }: ApiOptions): ApiServices {
  if (!services) throw new HttpError(503, "This API was started without the setup check and the integrations");
  return services;
}

function shiftOf({ store }: ApiOptions, id: string): string {
  if (!store.shift(id)) throw new HttpError(404, `There is no shift ${id}`);
  return id;
}

/** A failure of the speech service or of Discord is told as it is, as an answer and not as a broken API. */
async function told<Result>(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, error instanceof Error ? error.message : String(error));
  }
}

function addServices(app: FastifyInstance, context: RouteContext): void {
  const { now } = context;
  app.get("/api/setup", async () => {
    const items = await told(() => servicesOf(context).checkSetup());
    return { items, checkedAt: now().toISOString() };
  });
  app.get("/api/integrations", () => servicesOf(context).integrations());
  app.post<{ Params: { id: string } }>("/api/shifts/:id/voice-note", async ({ params: { id } }) => {
    const file = await told(() => servicesOf(context).voiceNote(shiftOf(context, id)));
    return { message: `The report is read aloud in ${file}, and its words are beside it.` };
  });
  // For the Listen button's <audio>: a sentence at a time, so the first is heard while the next is made. Each says what the
  // report says now.
  app.get<{ Params: { id: string } }>("/api/shifts/:id/voice", async ({ params: { id }, query }, reply) => {
    const { line } = readInput(VoiceQuery, query);
    const audio = await told(() => servicesOf(context).speak(shiftOf(context, id), line));
    return reply.type("audio/wav").send(Buffer.from(audio));
  });
  app.post<{ Params: { id: string } }>("/api/shifts/:id/discord", async ({ params: { id } }) => {
    const files = await told(() => servicesOf(context).postToDiscord(shiftOf(context, id)));
    return { message: `The report is posted to Discord, with ${files.join(" and ")}.` };
  });
}

/** The API reads the store, and writes only commands and decisions to it. Sharing a report writes only its own files. */
export function addRoutes(app: FastifyInstance, context: RouteContext): void {
  addReads(app, context);
  addStream(app, context);
  addWrites(app, context);
  addServices(app, context);
}
