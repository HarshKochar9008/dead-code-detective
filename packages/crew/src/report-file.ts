import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Report } from "@dcd/contracts";
import { type Store, createRedactor } from "@dcd/store";
import type { CrewConfig } from "./config.ts";
import { buildReport } from "./report.ts";
import { renderMarkdown } from "./report-markdown.ts";
import { messageOf } from "./workflows/steps.ts";

export interface ReportFileOptions {
  store: Store;
  runsDir: string;
  config: CrewConfig;
  now: () => Date;
}

const contentOf = (report: Report): string => JSON.stringify({ ...report, generatedAt: "" });

/** Keeps `runs/<shift>/report.md` up to date. A report that cannot be written is logged, and stops nothing. */
export class ReportFile {
  readonly #options: ReportFileOptions;
  readonly #clean = createRedactor();
  /** What the file of the newest shift holds. Empty after a start, so that the file is written then. */
  #written = "";

  constructor(options: ReportFileOptions) {
    this.#options = options;
  }

  write(shiftId: string): void {
    this.#guarded(() => this.#save(this.#build(shiftId)));
  }

  /** Writes the report of the newest shift again if that has ended and something in the report has changed. */
  refresh(): void {
    const shift = this.#options.store.shifts().at(-1);
    if (!shift || shift.endedAt === null) return;
    this.#guarded(() => {
      const report = this.#build(shift.id);
      if (contentOf(report) !== this.#written) this.#save(report);
    });
  }

  #build(shiftId: string): Report {
    const { store, config, now } = this.#options;
    return buildReport(store, shiftId, { config, now: now() });
  }

  /** Renames a finished file into place, so that a kill never leaves half a report. */
  #save(report: Report): void {
    const dir = join(this.#options.runsDir, report.shiftId);
    const file = join(dir, "report.md");
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.tmp`, this.#clean(renderMarkdown(report)));
    renameSync(`${file}.tmp`, file);
    this.#written = contentOf(report);
  }

  #guarded(work: () => void): void {
    try {
      work();
    } catch (error) {
      console.error(`The report could not be written: ${this.#clean(messageOf(error))}`);
    }
  }
}
