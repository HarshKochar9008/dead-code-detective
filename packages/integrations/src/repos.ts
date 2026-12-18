import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

/** The name makes a folder and a URL, so it can be nothing but GitHub's `owner/name`. */
const RepoName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[\w.-]+$/, "must be owner/name");
const Branch = z.string().regex(/^\w[\w./-]*$/, "must be a branch name");

export const RepoConfig = z.strictObject({
  repo: RepoName,
  /** The repository's default branch when missing. */
  branch: Branch.exactOptional(),
  sonarProject: z.string().min(1).exactOptional(),
  /** Why the crew must not work on it for now. It is still listed, so a person sees it and its reason. */
  hold: z.string().min(1).exactOptional(),
});
export type RepoConfig = z.infer<typeof RepoConfig>;

const RepoList = z
  .array(RepoConfig)
  .refine((repos) => new Set(repos.map(({ repo }) => repo.toLowerCase())).size === repos.length, {
    error: "lists a repository twice",
  });

function parseList(text: string): RepoConfig[] {
  const list = RepoList.safeParse(JSON.parse(text));
  if (!list.success) throw new Error(z.prettifyError(list.error));
  return list.data;
}

/** The entry of a repository. Nothing may be cloned, run or written to without one. */
export function configOf(repos: readonly RepoConfig[], repo: string): RepoConfig {
  const config = repos.find((each) => each.repo === repo);
  if (!config) throw new Error(`${repo} is not listed in repos.json`);
  return config;
}

/** The listed repositories that are on hold, with each one's reason. */
export function heldOf(repos: readonly RepoConfig[], chosen: readonly string[]): string[] {
  return [...new Set(chosen)].flatMap((repo) => {
    const hold = repos.find((each) => each.repo === repo)?.hold;
    return hold === undefined ? [] : [`${repo} is on hold: ${hold}`];
  });
}

/** Reads the repositories that the crew may clone and whose code it may run. */
export function readRepos(file = "repos.json"): RepoConfig[] {
  if (!existsSync(file)) {
    throw new Error(`There is no ${file}. Copy repos.example.json to repos.json and list your repositories in it`);
  }
  try {
    return parseList(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid. ${(error as Error).message}`, { cause: error });
  }
}
