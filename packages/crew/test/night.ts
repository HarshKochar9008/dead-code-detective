import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActivityEvent, type Candidate, findingKey } from "@dcd/contracts";
import type { FakeWorld } from "@dcd/integrations";
import { type Store, openStore } from "@dcd/store";
import { type CrewConfig, type Deps, extendDeps, fakeDeps, readConfig, runCrew } from "../src/index.ts";
import { commit, later, repo } from "./workflow-helpers.ts";

/** The waits that steps do themselves; every other wait is the crew with nothing to do. */
export const STEP_WAITS: readonly number[] = [2_000, 8_000, 30_000];
export const MINUTE_MS = 60_000;

const ref = { path: "src/b.ts", line: 1, text: "use()" };

/** What each kind of symbol looks like to the fake Archaeologist. */
const LOOKS = { high: {}, medium: { testOnly: true }, low: { unresolved: [ref] }, kept: { compilerRefs: [ref] } };

/** Two newer heads of main: one at which every candidate looks as before, and one that uses them all. */
export const STILL_DEAD = "c".repeat(40);
export const IN_USE = "d".repeat(40);

/** A candidate in its own file. Its name starts with the confidence it will get. */
export function suspect(symbol: string, path = `src/${symbol}.ts`): Candidate {
  return { key: findingKey("unused-export", path, symbol), type: "unused-export", path, symbol, detail: "never imported" };
}

export function worldOf(...symbols: string[]): Pick<FakeWorld, "candidates" | "main" | "reports"> {
  const looks = symbols.map((symbol) => {
    const look = Object.entries(LOOKS).find(([name]) => symbol.startsWith(name));
    return [symbol, look?.[1] ?? {}] as const;
  });
  const same = Object.fromEntries(looks);
  const used = Object.fromEntries(symbols.map((symbol) => [symbol, LOOKS.kept]));
  const reports = { [commit]: same, [later]: same, [STILL_DEAD]: same, [IN_USE]: used };
  return { candidates: symbols.map((symbol) => suspect(symbol)), main: commit, reports };
}

/** What a child process is told to do, as JSON in its second argument. */
export interface CrewScript {
  /** The only candidate; its name decides its confidence. */
  symbol: string;
  /** The first call with this name hangs, so that the parent can kill the child in it. */
  hangIn?: string;
  /** Main moves while the auditor reviews the change. */
  moveMain?: boolean;
  /** Main has moved to this commit by the time that the crew starts. */
  main?: string;
  /** The step that the approval wakes hangs. */
  hangOnApproval?: boolean;
}

export interface NightOptions {
  config?: Partial<CrewConfig>;
  label?: string;
  /** Called inside each step, under its name such as `survey.scan`. */
  onStep?: (step: string) => unknown;
  /** Called while the crew asks for the newest commit of a repository. */
  onHead?: () => unknown;
  /** Stands for repos.json, read again before each shift. */
  reloadRepos?: Deps["reloadRepos"];
}

/** A crew with fakes, whose clock moves only when somebody waits. */
export class Night {
  readonly dir = mkdtempSync(join(tmpdir(), "dcd-night-"));
  readonly dataDir = join(this.dir, "data");
  readonly runsDir = join(this.dir, "runs");
  readonly store: Store = openStore(this.dataDir);
  readonly fakes: ReturnType<typeof fakeDeps>;
  /** What SIGTERM does. */
  terminate = () => {};

  constructor(world: Partial<FakeWorld> & Pick<FakeWorld, "candidates" | "main"> = worldOf("high")) {
    this.fakes = fakeDeps({ dir: join(this.dir, "fakes"), store: this.store, world });
  }

  start(...repos: string[]): void {
    this.store.enqueueCommand("start", { repos: repos.length > 0 ? repos : [repo] });
  }

  /**
   * Runs the crew. Each time it has nothing to do and has waited, the next action happens; after the last one the
   * process is told to stop, as by SIGTERM.
   */
  async run(actions: (() => unknown)[] = [], { config, label, onStep, onHead, reloadRepos }: NightOptions = {}): Promise<void> {
    const left = [...actions];
    const stop = new AbortController();
    this.terminate = () => stop.abort();
    const deps = extendDeps(this.fakes, {
      delay: async (ms) => {
        await this.fakes.delay(ms);
        if (STEP_WAITS.includes(ms)) return;
        const act = left.shift();
        if (act) await act();
        else stop.abort();
      },
      onStep: async (workflow, step) => {
        await this.fakes.onStep(workflow, step);
        await onStep?.(`${workflow}.${step}`);
      },
      headOfMain: async (name) => {
        await onHead?.();
        return this.fakes.headOfMain(name);
      },
      ...(reloadRepos && { reloadRepos }),
    });
    await runCrew({
      dataDir: this.dataDir,
      runsDir: this.runsDir,
      deps,
      signal: stop.signal,
      config: { ...readConfig({}), ...config },
      ...(label === undefined ? {} : { label }),
    });
  }

  events(...kinds: string[]): ActivityEvent[] {
    const all = this.store.eventsAfter(0, 100_000).map(({ event }) => event);
    return kinds.length === 0 ? all : all.filter(({ kind }) => kinds.includes(kind));
  }

  /** Every step started so far, such as `survey.scan`. */
  steps(prefix = ""): string[] {
    return this.fakes.calls().flatMap(({ name }) => (name.includes(".") && name.startsWith(prefix) ? [name] : []));
  }

  /** Decides every unit that waits for approval. */
  decide(decision: "approved" | "rejected"): void {
    for (const { key } of this.store.units({ state: "parked-approval" })) {
      this.store.decide(key, decision, this.fakes.now().toISOString());
    }
  }

  outcomes(): Record<string, string | undefined> {
    return Object.fromEntries(this.store.units().map(({ path, state, outcome }) => [path, outcome ?? state]));
  }

  log(shiftId: string): string {
    return readFileSync(join(this.runsDir, shiftId, "log.txt"), "utf8");
  }

  close(): void {
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
