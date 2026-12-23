// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyTheme, initialTheme, Logo, ThemeToggle } from "../src/theme.tsx";
import { Meter, Place, percent } from "../src/ui.tsx";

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

describe("the budget meter and the row's place", () => {
  it("says what is left and what is used, and keeps shares between 0 and 100", () => {
    render(<Meter label="Model calls" used={287} cap={300} unit="calls" />);
    expect(screen.getByText("13 calls left.")).toBeTruthy();
    expect(screen.getByRole("meter", { name: "Model calls" }).getAttribute("aria-valuetext")).toBe("287 of 300 calls used");
    expect([percent(3, 4), percent(5, 4), percent(-1, 4), percent(1, 0)]).toEqual([75, 100, 0, 0]);
  });

  it("names a whole file once, and a symbol with its file", () => {
    render(
      <ul>
        <Place symbols={["web/next.config.ts"]} path="web/next.config.ts" repo="o/trusty" />
        <Place symbols={["answer"]} path="src/a.js" repo="o/lablens" />
      </ul>,
    );
    expect(screen.getByText("next.config.ts")).toBeTruthy();
    expect(screen.getByText("web")).toBeTruthy();
    expect(screen.getByText("answer")).toBeTruthy();
    expect(screen.getByText("src/a.js")).toBeTruthy();
  });
});
