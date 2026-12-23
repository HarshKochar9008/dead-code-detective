// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { parseRoute } from "../src/route.ts";
import { isRepository, partsOf, plainProblem } from "../src/screens/Setup.tsx";
import { fakeApi, openAt, shift, status } from "./helpers.tsx";

const checked = {
  items: [
    { ok: true, text: "git: git version 2.47" },
    { ok: false, text: "owner/a: GitHub: reading the branch main failed with status 404" },
  ],
  checkedAt: "2026-12-17T06:00:00.000Z",
};

describe("the Setup check", () => {
  it("has an address of its own, as the Integrations have", () => {
    expect(parseRoute("/setup")).toEqual({ name: "setup" });
    expect(parseRoute("/integrations")).toEqual({ name: "integrations" });
  });

  it("splits a line into what was checked and what was found, and keeps a line without a name whole", () => {
    expect(partsOf("git: git version 2.47")).toEqual({ title: "git", detail: "git version 2.47" });
    expect(partsOf("GITHUB_TOKEN is not set")).toEqual({ title: "GITHUB_TOKEN is not set", detail: undefined });
  });

  it("says a problem in plain words, without the link to GitHub's documentation", () => {
    expect(plainProblem("GitHub: reading the branch main of o/r failed with status 404: Not Found - https://docs.github.com/rest/x")).toBe(
      "Not found on GitHub. The repository or its branch main does not exist, or the token cannot see it.",
    );
    expect(plainProblem("Tirion is missing - https://example.com/install")).toBe("Tirion is missing");
  });

  it("tells a repository from a part of the system", () => {
    expect(isRepository("owner/a")).toBe(true);
    expect(isRepository("HarshKochar9008/Rocket.Chat")).toBe(true);
    expect(isRepository("git")).toBe(false);
    expect(isRepository("SONAR_TOKEN is not set, so only public SonarQube projects can be read")).toBe(false);
  });

  it("puts the problems first, apart, then the system and the repositories, and checks again when asked", async () => {
    const calls = fakeApi({
      "GET /api/status": status(),
      "GET /api/setup": { ...checked, items: [...checked.items, { ok: true, text: "owner/beta: main is at 1234567" }] },
      "GET /api/integrations": { voice: { on: false, service: null, problem: null }, discord: { on: false, problem: null, channel: null, channelProblem: null } },
    });
    openAt("/setup");
    expect(await screen.findByRole("heading", { level: 1, name: "1 problem to fix" })).toBeTruthy();
    const fixing = screen.getByRole("region", { name: "Needs fixing" });
    expect(within(fixing).getByText("owner/a")).toBeTruthy();
    expect(within(fixing).queryByText(/docs.github.com/)).toBeNull();
    expect(within(screen.getByRole("region", { name: "System" })).getByText("git version 2.47")).toBeTruthy();
    const repos = screen.getByRole("region", { name: "Repositories" });
    expect(within(repos).getByText("beta")).toBeTruthy();
    expect(within(repos).getByText("main · 1234567")).toBeTruthy();
    expect(within(repos).getByText("1 of 2 ready")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Check again" }));
    expect(calls.filter(({ path }) => path === "/api/setup")).toHaveLength(2);
  });

  it("says why the check could not run", async () => {
    fakeApi({
      "GET /api/status": status(),
      "GET /api/integrations": { voice: { on: false, service: null, problem: null }, discord: { on: false, problem: null, channel: null, channelProblem: null } },
    });
    openAt("/setup");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not run the check");
  });
});

describe("the Integrations", () => {
  it("posts the latest shift's report to Discord, and keeps the voice note off until it is set up", async () => {
    const calls = fakeApi({
      "GET /api/status": status({ latestShift: shift() }),
      "GET /api/integrations": { voice: { on: false, service: null, problem: null }, discord: { on: true, problem: null, channel: "https://discord.com/channels/222/333", channelProblem: null } },
      "POST /api/shifts/s1/discord": { message: "The report is posted to Discord, with report.md." },
    });
    openAt("/integrations");
    const voice = await screen.findByRole("region", { name: "Voice report" });
    expect(within(voice).getByRole("button", { name: "Make the voice note" }).hasAttribute("disabled")).toBe(true);
    expect(within(voice).getByText("Not set up")).toBeTruthy();
    const discord = screen.getByRole("region", { name: "Discord" });
    await userEvent.setup().click(within(discord).getByRole("button", { name: "Post the report" }));
    // Success is a short toast, not the server's sentence.
    expect((await screen.findByRole("status")).textContent).toBe("Report posted to Discord");
    expect(screen.queryByText("The report is posted to Discord, with report.md.")).toBeNull();
    expect(calls.some(({ method, path }) => method === "POST" && path === "/api/shifts/s1/discord")).toBe(true);
  });

  it("links to the shift's Morning Report, and opens help elsewhere in a new tab", async () => {
    fakeApi({
      "GET /api/status": status({ latestShift: shift() }),
      "GET /api/integrations": { voice: { on: false, service: null, problem: null }, discord: { on: true, problem: null, channel: "https://discord.com/channels/222/333", channelProblem: null } },
    });
    openAt("/integrations");
    const read = await screen.findByRole("link", { name: /Read the Morning Report/ });
    expect(parseRoute(new URL(read.getAttribute("href") ?? "", "https://x").pathname)).toEqual({ name: "report", shiftId: "s1" });
    const discord = screen.getByRole("region", { name: "Discord" });
    const channel = within(discord).getByRole("link", { name: /Open the channel in Discord/ });
    expect(channel.getAttribute("href")).toBe("https://discord.com/channels/222/333");
    expect(channel.getAttribute("target")).toBe("_blank");
    expect(channel.getAttribute("rel")).toContain("noopener");
    // Not set up: the voice card points to Setup check, which explains it.
    const voice = screen.getByRole("region", { name: "Voice report" });
    expect(within(voice).getByRole("link", { name: /How to set it up/ }).getAttribute("href")).toBe("/setup#sharing");
  });

  it("shows what is set up for sharing, and how to set up the rest", async () => {
    fakeApi({
      "GET /api/setup": checked,
      "GET /api/integrations": {
        voice: { on: false, service: null, problem: null },
        discord: { on: true, problem: null, channel: "https://discord.com/channels/222/333", channelProblem: null },
      },
    });
    openAt("/setup");
    const sharing = await screen.findByRole("region", { name: "Sharing" });
    const discord = await within(sharing).findByRole("listitem", { name: "Discord" });
    expect(within(discord).getByRole("link", { name: /Open the channel/ }).getAttribute("href")).toBe("https://discord.com/channels/222/333");
    expect(within(discord).queryByText("DISCORD_WEBHOOK_URL")).toBeNull();
    const voice = within(sharing).getByRole("listitem", { name: "Voice report" });
    expect(within(voice).getByText("VOICE_URL")).toBeTruthy();
    expect(within(voice).getByRole("link", { name: /Kokoro/ }).getAttribute("href")).toMatch(/^https:\/\//);
  });

  it("says what is wrong with a setting, and offers nothing to share before a shift", async () => {
    fakeApi({
      "GET /api/status": status(),
      "GET /api/integrations": { voice: { on: false, service: null, problem: "VOICE_URL must be an http or https address" }, discord: { on: true, problem: null, channel: "https://discord.com/channels/222/333", channelProblem: null } },
    });
    openAt("/integrations");
    expect(await screen.findByText("VOICE_URL must be an http or https address")).toBeTruthy();
    expect(screen.getByText("There is no report to share until a shift has run.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Post the report" }).hasAttribute("disabled")).toBe(true);
  });
});
