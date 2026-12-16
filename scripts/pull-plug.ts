import { parseArgs } from "node:util";
import { pullPlug } from "@dcd/crew";

// Kills the crew as a power cut would. `npm run crew` then goes on at the step that was running.
const { values } = parseArgs({ options: { fakes: { type: "boolean", default: false } } });
try {
  console.log(await pullPlug(values.fakes ? "data-fakes" : "data"));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  if (!values.fakes) console.error("For a crew with fakes, run: npm run demo:pull-plug -- --fakes");
  process.exitCode = 1;
}
