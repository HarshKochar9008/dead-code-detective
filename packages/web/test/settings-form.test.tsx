// @vitest-environment jsdom
import type { Settings } from "@dcd/contracts/browser";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { KeysSetup } from "../src/settings-form.tsx";
import { fakeApi } from "./helpers.tsx";

function settings(over: Partial<Settings> = {}): Settings {
  return {
    editable: true,
    model: "anthropic:claude-sonnet-5-5",
    vendors: [
      { vendor: "anthropic", keyName: "ANTHROPIC_API_KEY" },
      { vendor: "openai", keyName: "OPENAI_API_KEY" },
    ],
    secrets: [
      { name: "GITHUB_TOKEN", set: false, ending: null },
      { name: "ANTHROPIC_API_KEY", set: true, ending: "1234" },
      { name: "OPENAI_API_KEY", set: false, ending: null },
    ],
    ...over,
  };
}

describe("the keys on the setup screen", () => {
  it("says which keys are set without showing them, and saves only what was typed", async () => {
    const calls = fakeApi({
      "GET /api/settings": settings(),
      "POST /api/settings": { message: "Saved OPENAI_API_KEY in .env. Restart the crew so that it uses them; the setup check uses them now." },
    });
    const onSaved = vi.fn();
    render(<KeysSetup onSaved={onSaved} />);
    expect(await screen.findByText("Set · ends in …1234")).toBeTruthy();
    expect(screen.getByText("Not set")).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("AI vendor"), "openai");
    await user.clear(screen.getByLabelText("Model"));
    await user.type(screen.getByLabelText("Model"), "gpt-5");
    const key = screen.getByLabelText("openai API key");
    expect(key.getAttribute("type")).toBe("password");
    await user.type(key, " sk-new ");
    await user.click(save);

    expect(calls.find(({ method }) => method === "POST")?.body).toEqual({ model: "openai:gpt-5", secrets: { OPENAI_API_KEY: "sk-new" } });
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.getByText(/Restart the crew/)).toBeTruthy();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("says why a save failed and keeps what was typed", async () => {
    fakeApi({
      "GET /api/settings": settings(),
      "POST /api/settings": () => ({ status: 400, body: { error: "secrets.GITHUB_TOKEN: may hold only letters" } }),
    });
    render(<KeysSetup onSaved={vi.fn()} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("GitHub token"), "bad");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Not saved. secrets.GITHUB_TOKEN: may hold only letters");
    expect(screen.getByLabelText<HTMLInputElement>("GitHub token").value).toBe("bad");
  });

  it("only points to .env where the dashboard shows the fakes", async () => {
    fakeApi({ "GET /api/settings": settings({ editable: false }) });
    render(<KeysSetup onSaved={vi.fn()} />);
    expect(await screen.findByText(/keys are not saved here/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
