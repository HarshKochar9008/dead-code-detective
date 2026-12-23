import {
  Accepted,
  ApiError,
  type Decision,
  EventPage,
  FindingDetail,
  FindingPage,
  type FindingsQuery,
  Integrations,
  RepoList,
  Report,
  SetupCheck,
  Settings,
  type SettingsRequest,
  type StartRequest,
  Status,
} from "@dcd/contracts/browser";
import { z } from "zod";

/** An answer of the API that is not a success. */
export class ApiFailure extends Error {
  readonly status: number;
  readonly body: ApiError | null;

  constructor(status: number, body: ApiError | null) {
    super(body?.error ?? `The API answered with status ${status}`);
    this.name = "ApiFailure";
    this.status = status;
    this.body = body;
  }
}

async function call<Schema extends z.ZodType>(schema: Schema, path: string, init: RequestInit = {}): Promise<z.infer<Schema>> {
  const response = await fetch(path, { ...init, headers: { accept: "application/json", ...init.headers } });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = ApiError.safeParse(body);
    throw new ApiFailure(response.status, error.success ? error.data : null);
  }
  return schema.parse(body);
}

function post<Schema extends z.ZodType>(schema: Schema, path: string, body: unknown): Promise<z.infer<Schema>> {
  return call(schema, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const segment = encodeURIComponent;

type FindingFilter = Partial<Omit<FindingsQuery, "limit" | "offset">> & { limit?: number; offset?: number };

function queryOf(values: Record<string, string | number | undefined>): string {
  const entries = Object.entries(values).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]]));
  const query = new URLSearchParams(entries).toString();
  return query === "" ? "" : `?${query}`;
}

export const api = {
  status: () => call(Status, "/api/status"),
  repos: () => call(RepoList, "/api/repos"),
  findings: (filter: FindingFilter = {}) => call(FindingPage, `/api/findings${queryOf(filter)}`),
  finding: (repo: string, key: string) => call(FindingDetail, `/api/findings/${segment(key)}${queryOf({ repo })}`),
  events: (after: number, limit: number) => call(EventPage, `/api/events${queryOf({ after, limit })}`),
  report: (shiftId: string) => call(Report, `/api/shifts/${segment(shiftId)}/report`),
  start: (request: StartRequest) => post(Accepted, "/api/shift/start", request),
  stop: () => post(Accepted, "/api/shift/stop", {}),
  decide: (unitKey: string, decision: Decision) => post(Accepted, `/api/units/${segment(unitKey)}/decision`, { decision }),
  setup: () => call(SetupCheck, "/api/setup"),
  integrations: () => call(Integrations, "/api/integrations"),
  settings: () => call(Settings, "/api/settings"),
  saveSettings: (request: Partial<SettingsRequest>) => post(Accepted, "/api/settings", request),
  voiceNote: (shiftId: string) => post(Accepted, `/api/shifts/${segment(shiftId)}/voice-note`, {}),
  /** The report read aloud by the speech service in .env, for an <audio> to play. */
  voiceUrl: (shiftId: string, line: number) => `/api/shifts/${segment(shiftId)}/voice?line=${line}`,
  postToDiscord: (shiftId: string) => post(Accepted, `/api/shifts/${segment(shiftId)}/discord`, {}),
};

/** What went wrong, in words for the person in front of the page. */
export function errorText(error: unknown): string {
  if (error instanceof ApiFailure) return error.message;
  if (error instanceof z.ZodError) return "The API answered in a form that this page does not know. Are both from the same version?";
  return "The API cannot be reached. Start it with npm run api.";
}
