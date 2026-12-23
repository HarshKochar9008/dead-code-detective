import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

// The crew, the API and the dashboard in one terminal. `npm start -- --fakes` runs them with fakes; other words go to the crew.
// `npm run dev` (--dev) also runs the dashboard's dev server, and restarts the API by itself when its code changes.
const root = join(import.meta.dirname, "..");
const dev = process.argv.includes("--dev");
const args = process.argv.slice(2).filter((arg) => arg !== "--dev");
const fakes = args.includes("--fakes");

if (!dev && !existsSync(join(root, "packages/web/dist/index.html"))) {
  console.log("The dashboard is not built, so the API serves only its data. Build it once with: npm run build");
}

function run(name: string, command: string, commandArgs: string[], env = process.env): ChildProcess {
  // In a group of its own, a child gets Ctrl+C once, from here. The crew stops at once on a second one.
  const child = spawn(command, commandArgs, { cwd: root, stdio: "inherit", detached: true, env });
  child.on("exit", (code, signal) => console.log(`The ${name} ended (${signal ?? "exit code " + String(code)}).`));
  return child;
}

/** The local KittenTTS voice, when .env names one of its models: what npm run voice starts, without a terminal of its own. */
function startVoice(): ChildProcess | undefined {
  const file = join(root, ".env");
  const { VOICE_URL = "", VOICE_MODEL = "" } = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const model = VOICE_MODEL.trim();
  const port = URL.parse(VOICE_URL.trim())?.port;
  if (!/^kitten-tts-[a-z]+-0\.8$/.test(model) || !port) return undefined;
  // Only what uv needs: the voice gets none of the tokens in .env.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const voice = run("voice", "uv", ["run", join(root, "scripts/kitten-tts.py"), "--port", port, "--model", model], env);
  voice.on("error", (error) => console.log(`The voice did not start: ${error.message}. It needs uv: https://docs.astral.sh/uv/`));
  return voice;
}

const children = [
  run("API", process.execPath, [...(dev ? ["--watch"] : []), join(root, "packages/api/src/main.ts"), ...(fakes ? ["--fakes"] : [])]),
  run("crew", process.execPath, [join(root, "packages/crew/src/main.ts"), ...args]),
  // The dashboard with its changes shown at once, on http://127.0.0.1:5199. It is a part of dev only.
  ...(dev ? [run("dashboard", process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "--config", join(root, "packages/web/vite.config.ts"), "--port", "5199"])] : []),
];
const voice = startVoice();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const child of [...children, voice]) if (child?.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}

// The API stays when the crew ends, so the dashboard can say that the crew is down and how to start it again.
await Promise.all(children.map((child) => new Promise((done) => child.once("exit", done))));
// The voice is there for the API, so it ends with it, and its exit code is not the crew's.
voice?.kill();
process.exitCode = children.some((child) => (child.exitCode ?? 0) !== 0) ? 1 : 0;
