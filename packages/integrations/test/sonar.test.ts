import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InfraError, type PullHead, type RepoConfig, createSonar } from "../src/index.ts";
import { repo } from "./helpers.ts";
import { type HttpServer, type Reply, serve } from "./http-server.ts";

const TOKEN = "sonar-secret-token";
const PROJECT = "owner_app";
const HEAD = "a".repeat(40);
const CHANGED_AT = "2026-12-17T18:30:00Z";
const LIST = "/api/project_pull_requests/list";
const STATUS = "/api/qualitygates/project_status";

const minutesLater = (minutes: number) => new Date(Date.parse(CHANGED_AT) + minutes * 60_000);

let server: HttpServer;
let analyses: { key: string; commit?: { sha: string } }[];
let status: string;
let now: Date;

beforeEach(async () => {
  analyses = [{ key: "7", commit: { sha: HEAD } }];
  status = "OK";
  now = minutesLater(1);
  server = await serve(({ path }) => {
    if (path === LIST) return { body: { pullRequests: analyses } };
    return path === STATUS ? { body: { projectStatus: { status, conditions: [] } } } : undefined;
  });
});

afterEach(() => server.close());

interface Given {
  config?: RepoConfig;
  token?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function gate({ config = { repo, sonarProject: PROJECT }, token = TOKEN, ...more }: Given = {}) {
  const headOfPr = (): Promise<PullHead> => Promise.resolve({ commit: HEAD, changedAt: CHANGED_AT });
  const sonar = createSonar({ repos: [config], token, host: server.url, headOfPr, now: () => now, ...more });
  return sonar.gate(repo, 7);
}

const failure = (given?: Given) => gate(given).then(String, (error: unknown) => error as Error);
const always = (reply: Reply) => (server.override = () => reply);

it("keeps the token out of an error in which the server repeats it", async () => {
  always({ status: 401, body: { errors: [{ msg: `unknown token ${TOKEN}` }] } });
  const error = await failure();
  expect(String(error)).toContain("unknown token [redacted]");
  expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
});

describe("gate", () => {
  it.each([
    ["OK", "passed"],
    ["ERROR", "failed"],
    ["NONE", "pending"],
    ["SOMETHING_NEW", "pending"],
  ])("gives for %s that it is %s", async (given, expected) => {
    status = given;
    now = minutesLater(60);
    expect(await gate()).toBe(expected);
  });

  it("asks about this pull request of the project in repos.json, with the token in a header", async () => {
    await gate();
    const asked = server.requests.map(({ path, query }) => [path, Object.fromEntries(query)]);
    expect(asked).toEqual([
      [LIST, { project: PROJECT }],
      [STATUS, { projectKey: PROJECT, pullRequest: "7" }],
    ]);
    expect(server.requests.map(({ authorization }) => authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });

  it("sends no token where there is none", async () => {
    expect(await gate({ token: "" })).toBe("passed");
    expect(server.requests[0]?.authorization).toBeUndefined();
  });

  it("is not analysed without a project, and asks nothing", async () => {
    expect(await gate({ config: { repo } })).toBe("not-analysed");
    expect(server.requests).toEqual([]);
  });

  it.each([LIST, STATUS])("is not analysed when %s gives 404", async (missing) => {
    server.override = ({ path }) => (path === missing ? { status: 404, body: { errors: [{ msg: "not found" }] } } : undefined);
    expect(await gate()).toBe("not-analysed");
  });

  it.each<[string, typeof analyses]>([
    ["there is no analysis", []],
    ["only another pull request was analysed", [{ key: "8", commit: { sha: HEAD } }]],
    ["only an earlier commit was analysed", [{ key: "7", commit: { sha: "b".repeat(40) } }]],
    ["the analysis does not say of which commit it is", [{ key: "7" }]],
  ])("is pending when %s, and not analysed after 15 minutes", async (_kind, given) => {
    analyses = given;
    now = minutesLater(14);
    expect(await gate()).toBe("pending");
    now = minutesLater(15);
    expect(await gate()).toBe("not-analysed");
    expect(server.requests.map(({ path }) => path)).toEqual([LIST, LIST]);
  });

  it("is refused for a repository that is not listed", async () => {
    await expect(gate({ config: { repo: "owner/other" } })).rejects.toThrow(/not listed in repos.json/);
    expect(server.requests).toEqual([]);
  });
});

describe("failing", () => {
  it.each<[string, Reply]>([
    ["429", { status: 429 }],
    ["500", { status: 500 }],
    ["503 with a page", { status: 503, body: "<html>" }],
    ["a rate limit as 403", { status: 403, body: { errors: [{ msg: "Rate limit exceeded" }] } }],
    ["a closed connection", { hangUp: true }],
    ["no answer in time", { hang: true }],
  ])("is an InfraError for %s", async (_kind, reply) => {
    always(reply);
    expect(await failure({ timeoutMs: 300 })).toBeInstanceOf(InfraError);
  });

  it("is an InfraError when the crew is stopped", async () => {
    expect(await failure({ signal: AbortSignal.abort() })).toBeInstanceOf(InfraError);
  });

  it.each([
    [401, /SONAR_TOKEN/],
    [403, /"Browse".*SONAR_TOKEN/],
    [400, /status 400: the reason/],
  ])("is a normal error for %i that says what to do", async (code, message) => {
    always({ status: code, body: { errors: [{ msg: "the reason" }] } });
    const error = await failure();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InfraError);
    expect((error as Error).message).toMatch(message);
    expect(inspect(error, { depth: 9 })).not.toContain(TOKEN);
  });

  it("is a normal error for an answer that makes no sense, never a pass", async () => {
    always({ body: { projectStatus: {} } });
    await expect(gate()).rejects.toThrow(/pullRequests/);
  });
});

it("uses SonarQube Cloud unless told otherwise", async () => {
  const asked: string[] = [];
  const headOfPr = () => Promise.resolve({ commit: HEAD, changedAt: CHANGED_AT });
  const fetch = (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : String(input));
    return Promise.resolve(new Response("", { status: 404 }));
  };
  const sonar = createSonar({ repos: [{ repo, sonarProject: PROJECT }], token: TOKEN, headOfPr, fetch });
  expect(await sonar.gate(repo, 7)).toBe("not-analysed");
  expect(asked).toEqual([`https://sonarcloud.io${LIST}?project=${PROJECT}`]);
});
