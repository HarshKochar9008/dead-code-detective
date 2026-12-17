import type { PrRow } from "@dcd/contracts";
import type { Store } from "@dcd/store";
import type { Deps } from "./deps.ts";
import type { Journal } from "./journal.ts";
import { CHECK_FAILED, gateText } from "./step-log.ts";
import { candidateOf, shortCommit } from "./work.ts";
import { messageOf } from "./workflows/steps.ts";

/** Looks at what may have changed outside: new commits, pull requests and SonarQube's results. */
export class Watch {
  readonly #deps: Deps;
  readonly #store: Store;
  readonly #journal: Journal;

  constructor(deps: Deps, journal: Journal) {
    this.#deps = deps;
    this.#store = deps.save;
    this.#journal = journal;
  }

  async heads(repos: readonly string[]): Promise<void> {
    for (const repo of repos) await this.#check(`the newest commit of ${repo}`, () => this.#head(repo));
  }

  async prs(): Promise<void> {
    for (const pr of this.#store.prs({ state: "open" })) {
      await this.#check(`pull request #${pr.number} of ${pr.repo}`, () => this.#pr(pr));
    }
  }

  /** With nothing to do, what was kept for the next steps is not needed. It is made again when it is. */
  async tidy(): Promise<void> {
    await this.#check("whether the work folder can be tidied up", async () => this.#deps.tidy?.());
  }

  /** A check that fails is logged, and made again next time. */
  async #check(what: string, look: () => Promise<void>): Promise<void> {
    try {
      await look();
    } catch (error) {
      const id = `check.failed:${this.#journal.now()}:${what}`;
      this.#journal.write({ id, kind: CHECK_FAILED, message: `Could not check ${what}: ${messageOf(error)}` });
    }
  }

  async #head(repo: string): Promise<void> {
    const commit = await this.#deps.headOfMain(repo);
    const before = this.#store.head(repo);
    const now = this.#journal.now();
    this.#store.setHead(repo, commit, now);
    if (!before || before.commit === commit) return;
    const message = `Main of ${repo} has moved from ${shortCommit(before.commit)} to ${shortCommit(commit)}`;
    this.#journal.write({ id: `commit.new:${repo}:${commit}:${now}`, kind: "commit.new", message, repo });
  }

  async #pr(pr: PrRow): Promise<void> {
    const { state } = await this.#deps.pullRequest(pr.repo, pr.number);
    if (state !== "open") return this.#gone({ ...pr, state });
    // While its job still runs, the job itself looks at the gate.
    if (pr.gate === "pending" && this.#store.unit(pr.unitKey)?.state === "done") await this.#gate(pr);
  }

  async #gate(pr: PrRow): Promise<void> {
    const { repo, number } = pr;
    const gate = await this.#deps.gate(repo, number);
    if (gate === "pending") return;
    const passed = gate === "passed";
    if (passed) await this.#deps.markReady(repo, number);
    this.#store.upsertPr({ ...pr, gate, draft: !passed, updatedAt: this.#journal.now() });
    const id = `${repo}#${number}:gate:${gate}`;
    this.#journal.write({ id, kind: "gate", message: gateText(gate, `pull request #${number}`), repo, ref: pr.unitKey });
  }

  /** A person closed or merged it. If it was closed, its findings stay hidden until their code changes. */
  async #gone(pr: PrRow): Promise<void> {
    const { repo, number, state, unitKey: ref } = pr;
    const closed = state === "closed";
    const hashes = closed ? await this.#codeHashes(pr) : [];
    const text = closed
      ? "was closed without merging, so its findings are not reported again until their code changes"
      : "was merged";
    this.#store.transaction(() => {
      for (const [key, hash] of hashes) this.#store.suppress(repo, key, hash);
      this.#store.upsertPr({ ...pr, updatedAt: this.#journal.now() });
      const message = `Pull request #${number} ${text}`;
      this.#journal.write({ id: `${repo}#${number}:${state}`, kind: `pr.${state}`, message, repo, ref });
    });
  }

  async #codeHashes({ repo, unitKey }: PrRow): Promise<[key: string, hash: string][]> {
    const unit = this.#store.unit(unitKey);
    const hashes: [string, string][] = [];
    for (const key of unit?.findingKeys ?? []) {
      const row = this.#store.finding(repo, key);
      const commit = unit?.patch?.baseCommit ?? unit?.commit;
      if (row && commit) hashes.push([key, await this.#deps.codeHash(repo, commit, candidateOf(row))]);
    }
    return hashes;
  }
}
