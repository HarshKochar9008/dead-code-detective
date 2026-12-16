import { existsSync } from "node:fs";
import { main } from "./cli.ts";

if (existsSync(".env")) process.loadEnvFile(".env");
process.exit(await main(process.argv.slice(2)));
