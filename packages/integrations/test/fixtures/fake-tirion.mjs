#!/usr/bin/env node
// Stands in for Tirion. TIRION_FAKE names a JSON file that says what to change and how to end; next to it, what this
// process was given is written to `<file>.seen`.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { setInterval } from "node:timers";

const planFile = process.env.TIRION_FAKE;
const { files = {}, sh, result = {}, exit = 0, hang = false } = JSON.parse(readFileSync(planFile, "utf8"));
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const tree = option("--cd");

for (const [path, text] of Object.entries(files)) {
  const file = join(tree, path);
  mkdirSync(dirname(file), { recursive: true });
  if (text === null) rmSync(file);
  else writeFileSync(file, text);
}
if (sh) execFileSync("sh", ["-c", sh], { cwd: tree, stdio: "inherit" });

// The fields that version 0.5.0 writes.
const real = {
  session_id: "sess_1234",
  outcome: { status: "completed" },
  exit_code: exit,
  exit_classification: exit === 0 ? "success" : "failure",
  final_text: "Done.",
  permissions: { mode: "fail-on-ask", auto_approved: 0, denied: 0 },
};
const text = typeof result === "string" ? result : JSON.stringify({ ...real, ...result });
if (result !== null) writeFileSync(option("--result-file"), text);

const seen = { args, env: process.env, cwd: process.cwd(), pid: process.pid, stdin: readFileSync(0, "utf8") };
writeFileSync(`${planFile}.seen`, JSON.stringify(seen));
process.stdout.write("fake output\n");
process.exitCode = exit;
// Goes on changing files, as a real one does whose crew was killed.
if (hang) setInterval(() => writeFileSync(join(tree, "src", "late.ts"), String(Math.random())), 5);
