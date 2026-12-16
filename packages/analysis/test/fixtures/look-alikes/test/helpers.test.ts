import { onlyTested } from "../src/helpers.ts";

declare function describe(title: string, body: () => void): void;

describe("onlyTested", () => {
  onlyTested();
});
