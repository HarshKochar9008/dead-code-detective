import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.ts";
import { spokenDuration, voiceScript } from "../src/voice.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;

function report(extra: Partial<Report> = {}, night: Partial<Report["night"]> = {}): Report {
  return {
    shiftId: "2026-12-18T19-59-37-142Z-13",
    fake: false,
    generatedAt: "2026-12-19T03:00:00.000Z",
    repos: [{ repo: "owner/shop", commits: ["a".repeat(40)] }],
    counts: { found: 68, kept: 32, dead: 36, replaced: 0, readyPrs: 0 },
    decisions: [],
    pullRequests: [],
    night: {
      startedAt: "2026-12-18T19:59:37.000Z",
      endsAt: "2026-12-19T02:59:37.000Z",
      endedAt: "2026-12-19T02:59:37.000Z",
      until: "2026-12-19T02:59:37.000Z",
      runningMs: 7 * HOUR,
      busyMs: 21 * MINUTE,
      idleMs: 6 * HOUR + 39 * MINUTE,
      downMs: 0,
      longestStretchMs: 7 * HOUR,
      interruptions: [],
      patches: { tested: 1, passed: 1, failed: 0 },
      use: { model: { used: 287, cap: 300 }, tirion: { used: 3, cap: 15 } },
      failedLooks: 0,
      ...night,
    },
    kept: [],
    failures: [],
    waiting: { units: [], fullRepos: [], budget: [], findings: 0, repos: [] },
    ...extra,
  };
}

const decision = (n: number) => ({
  unitKey: n.toString(16).padStart(12, "0"),
  repo: "owner/shop",
  path: `src/a${n}.ts`,
  symbols: ["foo"],
  confidence: "low" as const,
  findingKeys: [],
  reasons: [],
  patch: null,
});

describe("spokenDuration", () => {
  it.each([
    [500, "less than a minute"],
    [59_000, "less than a minute"],
    [MINUTE, "1 minute"],
    [21 * MINUTE + 14_000, "21 minutes"],
    [HOUR, "1 hour"],
    [7 * HOUR + 5 * MINUTE, "7 hours and 5 minutes"],
    [2 * HOUR + MINUTE, "2 hours and 1 minute"],
  ])("says %d ms as %s", (ms, words) => {
    expect(spokenDuration(ms)).toBe(words);
  });
});

describe("voiceScript", () => {
  it("leads with what went wrong, then the findings, and ends with what waits", () => {
    const failures: Report["failures"] = [
      { problem: "patch-refused", repo: "owner/shop", path: "src/miners/druglabel.js", symbols: ["answer"], reason: "Tirion changed nothing" },
      { problem: "audit-refused", repo: "owner/shop", path: "eval/mcq.js", symbols: [], reason: "the README uses it" },
    ];
    const lines = voiceScript(report({ failures, decisions: [decision(1), decision(2)] }));
    expect(lines).toEqual([
      "Morning, boss. Here is the case file for the night of 18 December.",
      "No arrests: I opened no pull requests.",
      "2 changes were stopped for safety.",
      "answer, in druglabel.js: the patch was not acceptable.",
      "mcq.js: the Auditor refused the change.",
      "I was busy for 21 minutes of 7 hours. The rest was waiting.",
      "I used 287 of 300 model calls, and 3 of 15 Tirion runs.",
      "68 suspects. 32 had an alibi: something still uses them. 36 had none.",
      "2 cases are waiting on your desk. Approve or reject them in the dashboard.",
      "I never merge, and I never touch your main branch. The full record is in the log.",
    ]);
  });

  it("says when the crew went down and came back", () => {
    const interruptions: Report["night"]["interruptions"] = [
      { cause: "killed", from: "2026-12-18T20:00:00.000Z", to: "2026-12-18T20:00:34.000Z", ms: 34_000, resumedAt: { step: "opinion", repo: null } },
    ];
    const lines = voiceScript(report({}, { interruptions, downMs: 34_000 }));
    expect(lines).toContain("I went down once, for less than a minute in all, and picked up where I left off.");
  });

  it("names the limit that was reached", () => {
    const lines = voiceScript(report({ waiting: { units: [], fullRepos: [], budget: ["model"], findings: 3, repos: [] } }));
    expect(lines).toContain("I hit the limit of model calls. The rest waits for the next shift.");
  });

  it("counts open and ready pull requests, and keeps busy time short when the crew was mostly busy", () => {
    const pr = (number: number, draft: boolean) => ({
      unitKey: decision(number).unitKey,
      repo: "owner/shop",
      path: "src/a.ts",
      symbols: ["foo"],
      number,
      url: `https://github.com/owner/shop/pull/${number}`,
      state: "open" as const,
      draft,
      gate: draft ? ("failed" as const) : ("passed" as const),
    });
    const lines = voiceScript(
      report({ pullRequests: [pr(1, false), pr(2, true)], counts: { found: 2, kept: 0, dead: 2, replaced: 0, readyPrs: 1 } }, { busyMs: 6 * HOUR, idleMs: HOUR }),
    );
    expect(lines[1]).toBe("I opened 2 pull requests. 1 is ready for your review.");
    expect(lines.some((line) => line.startsWith("I was busy"))).toBe(false);
  });

  it("mentions only the first three stops by name", () => {
    const failures = [1, 2, 3, 4, 5].map((n) => ({ problem: "error" as const, repo: "owner/shop", path: `src/f${n}.ts`, symbols: [], reason: "x" }));
    const lines = voiceScript(report({ failures }));
    expect(lines.filter((line) => line.startsWith("f"))).toHaveLength(3);
    expect(lines).toContain("And 2 more, in the report.");
  });

  it("says plainly when nothing was found, and when the run was not real", () => {
    const lines = voiceScript(report({ fake: true, counts: { found: 0, kept: 0, dead: 0, replaced: 0, readyPrs: 0 } }));
    expect(lines[1]).toBe("This was a practice run with fakes. Nothing in it is real.");
    expect(lines).toContain("No suspects tonight.");
    expect(lines.some((line) => line.includes("desk"))).toBe(false);
  });

  it("says how many were looked at again since, so the counts add up to the written report", () => {
    const lines = voiceScript(report({ counts: { found: 51, kept: 23, dead: 28, replaced: 17, readyPrs: 0 } }));
    expect(lines).toContain("51 suspects. 23 had an alibi: something still uses them. 28 had none. 17 more were looked at again since, and are not counted here.");
  });

  it("names a whole file once", () => {
    const failures: Report["failures"] = [
      { problem: "audit-refused", repo: "owner/shop", path: "eval/mcq.js", symbols: ["eval/mcq.js"], reason: "the README uses it" },
    ];
    expect(voiceScript(report({ failures }))).toContain("mcq.js: the Auditor refused the change.");
  });

  it("speaks no Markdown or code marks", () => {
    const failures: Report["failures"] = [{ problem: "blocked", repo: "owner/shop", path: null, symbols: ["`x`"], reason: "**y**" }];
    expect(voiceScript(report({ failures })).join(" ")).not.toMatch(/[`*_#]/);
  });
});
