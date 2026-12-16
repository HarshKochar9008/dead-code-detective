import { Decision, openStore } from "../../src/index.ts";
import { time } from "../helpers.ts";

const [dir = "", decision] = process.argv.slice(2);
const store = openStore(dir);

function takeAll(): number[] {
  const taken: number[] = [];
  for (let command = store.takeCommand(); command; command = store.takeCommand()) taken.push(command.id);
  return taken;
}

process.once("message", () => {
  const result = store.decide("u1", Decision.parse(decision), time);
  for (let i = 0; i < 25; i++) store.countUse("s1", "model");
  process.send?.({ result, taken: takeAll() });
  store.close();
  process.disconnect();
});
process.send?.("ready");
