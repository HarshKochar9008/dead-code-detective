// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, initialTheme, Logo, ThemeToggle } from "../src/theme.tsx";
import { Honeycomb, PartsBar, percent } from "../src/ui.tsx";

function prefers(dark: boolean, calm = false): void {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("dark") ? dark : calm }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.className = "";
  Reflect.deleteProperty(document, "startViewTransition");
});

describe("the theme", () => {
  it("follows the system until a choice is stored", () => {
    prefers(true);
    expect(initialTheme()).toBe("dark");
    prefers(false);
    expect(initialTheme()).toBe("light");
    localStorage.setItem("dcd-theme", "dark");
    expect(initialTheme()).toBe("dark");
  });

  it("still starts when storage is switched off", () => {
    prefers(true);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("off");
    });
    expect(initialTheme()).toBe("dark");
    vi.restoreAllMocks();
  });

  it("switches and remembers, through a view transition where there is one", async () => {
    prefers(false);
    applyTheme("light");
    const started: string[] = [];
    Object.assign(document, {
      startViewTransition: (swap: () => void) => {
        started.push("yes");
        swap();
      },
    });
    render(<ThemeToggle />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Switch to the dark theme" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("dcd-theme")).toBe("dark");
    expect(started).toEqual(["yes"]);
    expect(document.documentElement.style.getPropertyValue("--reveal-x")).toMatch(/px$/);

    await user.click(screen.getByRole("button", { name: "Switch to the light theme" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("switches at once when motion is reduced, even if storage refuses", async () => {
    prefers(false, true);
    Object.assign(document, { startViewTransition: () => expect.unreachable("no transition when motion is reduced") });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    render(<ThemeToggle />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Switch to the dark theme" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    vi.restoreAllMocks();
  });

  it("names the logo", () => {
    render(<Logo />);
    expect(screen.getByRole("img", { name: "007 Detective" })).toBeTruthy();
  });
});

describe("the honeycomb and the split bar", () => {
  it("lists every share in words, with a dash where there is nothing to share", () => {
    render(
      <Honeycomb
        label="Shares"
        cells={[
          { label: "High", value: 90 },
          { label: "Middle", value: 50 },
          { label: "Low", value: 10 },
          { label: "None", value: null },
          { label: "Zero", value: 0 },
          { label: "Full", value: 100 },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem").map(({ textContent }) => textContent);
    expect(items).toEqual(["90%High", "50%Middle", "10%Low", "–None", "0%Zero", "100%Full"]);
  });

  it("gives the numbers in its key and keeps shares between 0 and 100", () => {
    render(
      <PartsBar
        label="Patches"
        parts={[
          { value: 3, label: "held", tone: "success" },
          { value: 0, label: "worse", tone: "critical" },
          { value: 1, label: "open", tone: "neutral" },
        ]}
      />,
    );
    expect(screen.getByText("held")).toBeTruthy();
    expect([percent(3, 4), percent(5, 4), percent(-1, 4), percent(1, 0)]).toEqual([75, 100, 0, 0]);
  });
});
