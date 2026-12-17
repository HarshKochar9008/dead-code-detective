import type { GateStatus } from "@dcd/contracts";
import { z } from "zod";
import type { GitHub } from "./github.ts";
import { type HttpOptions, httpError, limitedFetch } from "./http.ts";
import { type RepoConfig, configOf } from "./repos.ts";
import { InfraError, type Integrations } from "./types.ts";

const DEFAULT_HOST = "https://sonarcloud.io";
const ANALYSIS_WAIT_MS = 15 * 60_000;

export interface SonarOptions extends HttpOptions, Pick<GitHub, "headOfPr"> {
  repos: readonly RepoConfig[];
  /** May be empty where the projects are public. */
  token: string;
  host?: string;
  now?: () => Date;
}

const Analyses = z.object({
  pullRequests: z.array(
    z.object({ key: z.string(), commit: z.object({ sha: z.string().optional() }).optional() }),
  ),
});
const Gate = z.object({ projectStatus: z.object({ status: z.string() }) });
const Problems = z.object({ errors: z.array(z.object({ msg: z.string() })) });

/** Any other status, such as NONE, says nothing yet and must not count as a pass. */
const RESULTS = new Map<string, GateStatus>([
  ["OK", "passed"],
  ["ERROR", "failed"],
]);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const problemIn = (text: string) =>
  Problems.safeParse(parsed(text)).data?.errors.map(({ msg }) => msg).join("; ") ?? "";

/** Reads the quality gate of pull requests from SonarQube. */
export function createSonar(options: SonarOptions): Pick<Integrations, "gate"> {
  const { repos, token, host = DEFAULT_HOST, headOfPr, now = () => new Date() } = options;
  const fetch = limitedFetch(options);
  const access = { tokenName: "SONAR_TOKEN", permission: "Browse", token: token.trim() };
  const headers: Record<string, string> = token.trim() === "" ? {} : { authorization: `Bearer ${token}` };

  /** Gives undefined for a 404: SonarQube does not know the project. */
  async function ask<T>(schema: z.ZodType<T>, path: string, query: Record<string, string>): Promise<T | undefined> {
    const task = `SonarQube: reading ${path}`;
    const url = new URL(path, host);
    url.search = new URLSearchParams(query).toString();
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, { headers });
      text = await response.text();
    } catch (error) {
      throw new InfraError(`${task} got no answer: ${(error as Error).message}`, { cause: error });
    }
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw httpError({ task, status: response.status, text: problemIn(text), headers: response.headers }, access);
    }
    return schema.parse(parsed(text));
  }

  return {
    async gate(repo, number) {
      const { sonarProject: project } = configOf(repos, repo);
      if (project === undefined) return "not-analysed";
      const head = await headOfPr(repo, number);
      const analyses = await ask(Analyses, "/api/project_pull_requests/list", { project });
      if (!analyses) return "not-analysed";
      const pullRequest = String(number);
      const isDone = analyses.pullRequests.some(({ key, commit }) => key === pullRequest && commit?.sha === head.commit);
      if (!isDone) {
        const waited = now().getTime() - Date.parse(head.changedAt);
        return waited < ANALYSIS_WAIT_MS ? "pending" : "not-analysed";
      }
      const result = await ask(Gate, "/api/qualitygates/project_status", { projectKey: project, pullRequest });
      return result ? (RESULTS.get(result.projectStatus.status) ?? "pending") : "not-analysed";
    },
  };
}
