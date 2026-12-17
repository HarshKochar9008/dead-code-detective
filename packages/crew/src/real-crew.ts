import {
  Worktrees,
  createAnalysis,
  createChecks,
  createCleaner,
  createFiles,
  createGitHub,
  createSonar,
} from "@dcd/integrations";
import type { Store } from "@dcd/store";
import type { ModelProvider } from "@future-agi/omega-core";
import { createAuditor, createInvestigator } from "./agents.ts";
import type { Deps } from "./deps.ts";
import { createModel } from "./model.ts";
import type { Addresses, Setup } from "./setup.ts";
import { realDelay } from "./time.ts";

export interface RealDepsOptions {
  setup: Setup;
  store: Store;
  /** Tirion's result files are kept here. */
  dataDir: string;
  /** Instead of the model in the setup. */
  model?: ModelProvider;
  addresses?: Addresses;
}

/** Everything a crew needs, all of it real. Nothing is made, asked or run before one of the functions is called. */
export function realDeps(options: RealDepsOptions): Deps {
  const { setup, store, dataDir, model = createModel(options.setup.model), addresses = {} } = options;
  const { config, repos, workDir, githubToken: token } = setup;
  const { apiUrl, cloneUrl } = addresses;
  const worktrees = new Worktrees({ workDir, repos, ...(cloneUrl && { cloneUrl }) });
  const analysis = createAnalysis({ worktrees, repos });
  const github = createGitHub({ worktrees, repos, store, token, ...(apiUrl !== undefined && { apiUrl }) });
  return {
    ...analysis,
    ...createChecks({ worktrees, save: store }),
    ...createCleaner({ worktrees, dataDir, config, references: analysis.references }),
    ...github,
    ...createSonar({ repos, token: setup.sonarToken, host: config.sonarHost, headOfPr: github.headOfPr }),
    agents: { investigator: createInvestigator(model.id), auditor: createAuditor(model.id) },
    providers: [model],
    withFiles: createFiles(worktrees),
    decision: (unitKey) => store.decision(unitKey),
    now: () => new Date(),
    delay: realDelay,
    save: store,
  };
}
