import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type RepoConfig,
  Worktrees,
  type WorktreesOptions,
  createGitHub,
  exec,
  readRepos,
  readWorkDir,
} from "@dcd/integrations";
import { type CrewConfig, readConfig } from "./config.ts";
import { type ModelChoice, readModel } from "./model.ts";
import { shortCommit } from "./work.ts";
import { messageOf } from "./workflows/steps.ts";

const PROGRAM_TIMEOUT_MS = 30_000;

/** Everything that a real crew needs to know before it starts. */
export interface Setup {
  config: CrewConfig;
  repos: RepoConfig[];
  workDir: string;
  githubToken: string;
  /** Empty where the SonarQube projects are public or there are none. */
  sonarToken: string;
  model: ModelChoice;
}

export interface SetupResult {
  /** What is missing or wrong, one line for each setting. */
  problems: string[];
  /** Only if there are no problems. */
  setup?: Setup;
  config?: CrewConfig;
}

/** Other addresses than those of GitHub, for tests. */
export interface Addresses {
  apiUrl?: string;
  cloneUrl?: NonNullable<WorktreesOptions["cloneUrl"]>;
}

function listedRepos(root: string): RepoConfig[] {
  const repos = readRepos(join(root, "repos.json"));
  if (repos.length === 0) throw new Error("repos.json lists no repository");
  return repos;
}

function githubToken(env: NodeJS.ProcessEnv): string {
  const token = env.GITHUB_TOKEN?.trim() ?? "";
  if (token === "") throw new Error("GITHUB_TOKEN is not set");
  return token;
}

/** Reads the configuration and collects everything that is wrong with it. Makes nothing and runs nothing. */
export function readSetup(root: string, env: NodeJS.ProcessEnv): SetupResult {
  const problems: string[] = [];
  const take = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch (error) {
      problems.push(messageOf(error));
      return undefined;
    }
  };
  const repos = take(() => listedRepos(root));
  const token = take(() => githubToken(env));
  const model = take(() => readModel(env));
  const config = take(() => readConfig(env));
  const workDir = take(() => readWorkDir(env));
  const result = { problems, ...(config && { config }) };
  if (!repos || !token || !model || !config || !workDir) return result;
  const sonarToken = env.SONAR_TOKEN?.trim() ?? "";
  return { ...result, setup: { config, repos, workDir, githubToken: token, sonarToken, model } };
}

export interface CheckLine {
  ok: boolean;
  text: string;
}

async function checkProgram(name: string, program: string, home: string): Promise<CheckLine> {
  try {
    const { code, out, timedOut } = await exec(program, ["--version"], {
      cwd: tmpdir(),
      env: { HOME: home },
      timeoutMs: PROGRAM_TIMEOUT_MS,
    });
    const said = out.trim().split("\n")[0] ?? "";
    if (timedOut) return { ok: false, text: `${name}: ${program} --version did not end` };
    return code === 0 ? { ok: true, text: `${name}: ${said}` } : { ok: false, text: `${name}: exit code ${code}. ${said}` };
  } catch (error) {
    return { ok: false, text: `${name}: ${messageOf(error)}` };
  }
}

async function checkRepos(setup: Setup, { apiUrl, cloneUrl }: Addresses): Promise<CheckLine[]> {
  const { repos, workDir, githubToken: token } = setup;
  const worktrees = new Worktrees({ workDir, repos, ...(cloneUrl && { cloneUrl }) });
  const noPushes = {
    push: () => undefined,
    setPush() {
      throw new Error("A check must not push");
    },
  };
  const github = createGitHub({ worktrees, repos, store: noPushes, token, ...(apiUrl !== undefined && { apiUrl }) });

  async function problemOf(repo: string): Promise<string | undefined> {
    if ((await github.mayPush(repo)) === false) return "the owner of GITHUB_TOKEN may not push to it";
    const problem = await worktrees.cloneProblem(repo);
    return problem && `it cannot be cloned, which needs a public repository: ${problem}`;
  }

  async function checkRepo({ repo, branch = "its main branch" }: RepoConfig): Promise<CheckLine> {
    try {
      const head = await github.headOfMain(repo);
      const problem = await problemOf(repo);
      const found = problem ?? `${branch} is at ${shortCommit(head)}`;
      return { ok: problem === undefined, text: `${repo}: ${found}` };
    } catch (error) {
      return { ok: false, text: `${repo}: ${messageOf(error)}` };
    }
  }

  const lines: CheckLine[] = [];
  for (const each of repos) lines.push(await checkRepo(each));
  return lines;
}

const SONAR_NOTE = "SONAR_TOKEN is not set, so only public SonarQube projects can be read";

/** Says whether everything that the crew needs is there. It reads, and changes nothing here or on GitHub. */
export async function checkSetup({ problems, setup, config }: SetupResult, addresses: Addresses = {}): Promise<CheckLine[]> {
  return [
    ...problems.map((text) => ({ ok: false, text })),
    await checkProgram("git", "git", tmpdir()),
    // Tirion's login is in the user's real home.
    ...(config ? [await checkProgram("Tirion", config.tirionBin, homedir())] : []),
    ...(setup?.sonarToken === "" ? [{ ok: true, text: SONAR_NOTE }] : []),
    ...(setup ? await checkRepos(setup, addresses) : []),
  ];
}
