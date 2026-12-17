import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// The crew, the API and the dashboard in one terminal. `npm start -- --fakes` runs them with fakes; other words go to the crew.
const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const fakes = args.includes("--fakes");

if (!existsSync(join(root, "packages/web/dist/index.html"))) {
  console.log("The dashboard is not built, so the API serves only its data. Build it once with: npm run build");
}

function run(name: string, entry: string, entryArgs: string[]): ChildProcess {
  // In a group of its own, a child gets Ctrl+C once, from here. The crew stops at once on a second one.
  const child = spawn(process.execPath, [join(root, entry), ...entryArgs], { cwd: root, stdio: "inherit", detached: true });
  child.on("exit", (code, signal) => console.log(`The ${name} ended (${signal ?? "exit code " + String(code)}).`));
  return child;
}

const children = [
  run("API", "packages/api/src/main.ts", fakes ? ["--fakes"] : []),
  run("crew", "packages/crew/src/main.ts", args),
];

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}

// The API stays when the crew ends, so the dashboard can say that the crew is down and how to start it again.
await Promise.all(children.map((child) => new Promise((done) => child.once("exit", done))));
process.exitCode = children.some((child) => (child.exitCode ?? 0) !== 0) ? 1 : 0;
