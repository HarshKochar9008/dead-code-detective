import { subpath } from "used-dependency/subpath";
import { aliased } from "@app/aliased";
import { viaBarrel } from "./barrel.ts";
import { loadPlugin } from "./load-plugin.ts";
import { runAction } from "./registry.ts";
import { Page } from "./page.tsx";

export { throughEntry } from "./helpers.ts";

export function start(name: string): unknown {
  return [subpath, aliased(), viaBarrel(), loadPlugin(name), runAction(), Page];
}
