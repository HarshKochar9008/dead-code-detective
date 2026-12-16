import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  Candidate,
  CheckResult,
  Confidence,
  GateStatus,
  Opinion,
  Patch,
  ReferenceReport,
  ValidationReport,
  Verdict,
} from "@dcd/contracts";
import type { Decision, Store } from "@dcd/store";
import { InfraError, type Integrations, type PullRequest, RefusedError, type Unit } from "./types.ts";

const ONE_HOUR_MS = 3_600_000;
const START = "2026-12-17T18:30:00.000Z";
const LEVELS: readonly Confidence[] = ["low", "medium", "high"];
const PASSING: CheckResult[] = [{ name: "tests", status: "pass", tests: 3, ms: 5, tail: "" }];

const ERRORS = { infra: InfraError, refused: RefusedError, other: Error };

/** What the fakes answer. It is not stored: give a restarted process the same world. */
export interface FakeWorld {
  candidates: Candidate[];
  /** The first head of main. */
  main: string;
  baseline: CheckResult[];
  /** The checks with any patch applied. */
  after: CheckResult[];
  /** By commit and symbol, what differs from a report without a single reference. */
  reports: Record<string, Record<string, Partial<ReferenceReport>>>;
  /** By commit. Without one, the patch removes one line for each finding. */
  diffs: Record<string, string>;
  /** By commit. */
  codeHashes: Record<string, string>;
  /** Given one after another; the last one repeats. */
  gates: GateStatus[];
  /** What a pull request is found to be when it is opened. */
  prState: PullRequest["state"];
  vortex: Patch["vortex"];
}

export interface FakeCall {
  name: string;
  args: string[];
}

export interface FakePr extends PullRequest {
  repo: string;
  branch: string;
  body: string;
  draft: boolean;
}

export interface FakesOptions {
  /** Calls and state are kept here, so a restarted process goes on where the last one was killed. */
  dir: string;
  store: Store;
  world: Pick<FakeWorld, "candidates" | "main"> & Partial<FakeWorld>;
  onHang?: (name: string) => void;
}

interface Failure {
  times: number;
  kind: keyof typeof ERRORS;
  message: string;
}

interface State {
  main: string;
  clock: string;
  gatesGiven: number;
  failures: Record<string, Failure>;
  hangs: string[];
  prs: FakePr[];
}

const sha256 = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex");

function removalOf({ path, findings }: Unit): string {
  const lines = findings.map(({ symbol }) => `-export const ${symbol} = 1;`);
  const header = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -1,${lines.length} +0,0 @@`];
  return [...header, ...lines, ""].join("\n");
}

function ruledConfidence(report: ReferenceReport, opinion: Opinion | null, hasTests: boolean): Confidence {
  if (opinion === null || report.dynamicReach || report.unresolved.length > 0) return "low";
  return report.testOnly || !hasTests || opinion.objections.length > 0 ? "medium" : "high";
}

/** Fakes of every integration. They can be told to fail, to hang or to move main, also across restarts. */
export class Fakes implements Integrations {
  readonly save: Store;
  readonly #world: FakeWorld;
  readonly #stateFile: string;
  readonly #callsFile: string;
  readonly #onHang: (name: string) => void;

  constructor({ dir, store, world, onHang = () => {} }: FakesOptions) {
    mkdirSync(dir, { recursive: true });
    this.save = store;
    this.#stateFile = join(dir, "state.json");
    this.#callsFile = join(dir, "calls.jsonl");
    this.#onHang = onHang;
    this.#world = {
      baseline: PASSING,
      after: PASSING,
      reports: {},
      diffs: {},
      codeHashes: {},
      gates: ["passed"],
      prState: "open",
      vortex: "not-available",
      ...world,
    };
  }

  /** The next calls of this function fail. */
  fail(name: string, { times = 1, kind = "infra", message = "connection reset" }: Partial<Failure> = {}): void {
    this.#update(({ failures }) => (failures[name] = { times, kind, message }));
  }

  /** The next call of this function hangs after its effect, or the next start of this step, named `workflow.step`. */
  hangIn(name: string): void {
    this.#update(({ hangs }) => hangs.push(name));
  }

  moveMain(commit: string): void {
    this.#update((state) => (state.main = commit));
  }

  /** What a person does to a pull request on GitHub. */
  setPrState(repo: string, number: number, state: PullRequest["state"]): void {
    this.#changePr(repo, number, (pr) => (pr.state = state));
  }

  calls(name?: string): FakeCall[] {
    if (!existsSync(this.#callsFile)) return [];
    const lines = readFileSync(this.#callsFile, "utf8").trim().split("\n");
    const calls = lines.map((line) => JSON.parse(line) as FakeCall);
    return name === undefined ? calls : calls.filter((call) => call.name === name);
  }

  prs(): FakePr[] {
    return this.#state().prs;
  }

  /** Records a call, then fails, acts or hangs as told. Use it for a fake model too, under any name. */
  async call<T>(name: string, args: string[], effect: () => T): Promise<T> {
    appendFileSync(this.#callsFile, `${JSON.stringify({ name, args } satisfies FakeCall)}\n`);
    this.#failIfTold(name);
    const result = effect();
    await this.#hangIfTold(name);
    return result;
  }

  async onStep(workflow: string, step: string): Promise<void> {
    await this.call(`${workflow}.${step}`, [], () => {});
  }

  scan(repo: string, commit: string): Promise<Candidate[]> {
    return this.call("scan", [repo, commit], () => this.#world.candidates);
  }

  references(repo: string, commit: string, { key, symbol }: Candidate): Promise<ReferenceReport> {
    return this.call("references", [repo, commit, symbol], () => ({
      key,
      compilerRefs: [],
      textMatches: [],
      testOnly: false,
      dynamicReach: false,
      entryPoint: false,
      unresolved: [],
      ...this.#world.reports[commit]?.[symbol],
    }));
  }

  score(
    report: ReferenceReport,
    { key }: Candidate,
    opinion: Opinion | null,
    { hasTests }: { hasTests: boolean },
  ): Verdict {
    if (report.entryPoint || report.compilerRefs.length > 0) {
      return { key, status: "kept", confidence: null, reasons: ["it is used"] };
    }
    const ruled = ruledConfidence(report, opinion, hasTests);
    const level = Math.min(LEVELS.indexOf(ruled), LEVELS.indexOf(opinion?.cap ?? "high"));
    return { key, status: "dead", confidence: LEVELS[level] ?? "low", reasons: ["no references"] };
  }

  codeHash(repo: string, commit: string, { key, symbol }: Candidate): Promise<string> {
    return this.call("codeHash", [repo, commit, symbol], () => this.#world.codeHashes[commit] ?? sha256(key));
  }

  baseline(repo: string, commit: string): Promise<CheckResult[]> {
    return this.call("baseline", [repo, commit], () => this.#world.baseline);
  }

  patch(unit: Unit): Promise<Patch> {
    const { key, commit, path, findings } = unit;
    return this.call("patch", [key, commit], () => ({
      unitKey: key,
      branch: `dead-code/${key}-${commit.slice(0, 7)}`,
      baseCommit: commit,
      commit: sha256(key, commit).slice(0, 40),
      files: [path],
      diff: this.#world.diffs[commit] ?? removalOf(unit),
      added: 0,
      removed: findings.length,
      tirionSession: "fake-session",
      vortex: this.#world.vortex,
    }));
  }

  validate(repo: string, { commit }: Patch): Promise<ValidationReport> {
    const { baseline, after } = this.#world;
    const passed = new Set(baseline.filter(({ status }) => status === "pass").map(({ name }) => name));
    const ok = !after.some(({ name, status }) => status === "fail" && passed.has(name));
    return this.call("validate", [repo, commit], () => ({ ok, baseline, after }));
  }

  findPr(repo: string, branch: string): Promise<PullRequest | undefined> {
    return this.call("findPr", [repo, branch], () => {
      const pr = this.#prOf(repo, branch);
      return pr && { number: pr.number, url: pr.url, state: pr.state };
    });
  }

  openPr(repo: string, { branch }: Patch, body: string): Promise<PullRequest> {
    return this.call("openPr", [repo, branch], () => {
      const { number, url, state } = this.#prOf(repo, branch) ?? this.#createPr(repo, branch, body);
      return { number, url, state };
    });
  }

  pullRequest(repo: string, number: number): Promise<PullRequest> {
    return this.call("pullRequest", [repo, String(number)], () => {
      const pr = this.prs().find((each) => each.repo === repo && each.number === number);
      if (!pr) throw new Error(`${repo} has no pull request #${number}`);
      return { number, url: pr.url, state: pr.state };
    });
  }

  gate(repo: string, number: number): Promise<GateStatus> {
    return this.call("gate", [repo, String(number)], () => {
      const given = this.#update((state) => state.gatesGiven++);
      return this.#world.gates[given] ?? this.#world.gates.at(-1) ?? "pending";
    });
  }

  async markReady(repo: string, number: number): Promise<void> {
    await this.call("markReady", [repo, String(number)], () =>
      this.#changePr(repo, number, (pr) => (pr.draft = false)),
    );
  }

  headOfMain(repo: string): Promise<string> {
    return this.call("headOfMain", [repo], () => this.#state().main);
  }

  decision(unitKey: string): Decision | undefined {
    return this.save.decision(unitKey);
  }

  now(): Date {
    return new Date(this.#state().clock);
  }

  /** Moves the clock instead of waiting. */
  async delay(ms: number): Promise<void> {
    await this.call("delay", [String(ms)], () =>
      this.#update((state) => (state.clock = new Date(Date.parse(state.clock) + ms).toISOString())),
    );
  }

  #prOf(repo: string, branch: string): FakePr | undefined {
    return this.prs().find((pr) => pr.repo === repo && pr.branch === branch);
  }

  #changePr(repo: string, number: number, change: (pr: FakePr) => void): void {
    this.#update(({ prs }) => prs.filter((pr) => pr.repo === repo && pr.number === number).forEach(change));
  }

  #createPr(repo: string, branch: string, body: string): FakePr {
    return this.#update(({ prs }) => {
      const number = prs.filter((pr) => pr.repo === repo).length + 1;
      const url = `https://github.com/${repo}/pull/${number}`;
      const pr: FakePr = { repo, number, url, branch, body, draft: true, state: this.#world.prState };
      prs.push(pr);
      return pr;
    });
  }

  #failIfTold(name: string): void {
    const failure = this.#update(({ failures }) => {
      const found = failures[name];
      if (found) found.times--;
      return found;
    });
    if (failure && failure.times >= 0) throw new ERRORS[failure.kind](failure.message);
  }

  async #hangIfTold(name: string): Promise<void> {
    if (!this.#state().hangs.includes(name)) return;
    this.#update((state) => (state.hangs = state.hangs.filter((each) => each !== name)));
    this.#onHang(name);
    await sleep(ONE_HOUR_MS);
  }

  #state(): State {
    if (existsSync(this.#stateFile)) return JSON.parse(readFileSync(this.#stateFile, "utf8")) as State;
    return { main: this.#world.main, clock: START, gatesGiven: 0, failures: {}, hangs: [], prs: [] };
  }

  /** Writes a new file and renames it, so a kill never leaves half a state. */
  #update<T>(change: (state: State) => T): T {
    const state = this.#state();
    const result = change(state);
    writeFileSync(`${this.#stateFile}.tmp`, JSON.stringify(state));
    renameSync(`${this.#stateFile}.tmp`, this.#stateFile);
    return result;
  }
}
