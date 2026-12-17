import { type MouseEvent, useState } from "react";
import { flushSync } from "react-dom";
import logoUrl from "./assets/logo.png";
import markUrl from "./assets/mark.png";

export type Theme = "light" | "dark";

const THEME_KEY = "dcd-theme";

/** The theme chosen before, or else the system's. */
export function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Storage can be switched off; the system's choice still counts.
  }
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function remember(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Not remembered, but switched all the same.
  }
}

function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function calm(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * A round button that switches between the light and the dark theme. Where the browser has view transitions, the new theme
 * grows out of the button as a blurred circle (the reveal idea after rudrodip's theme-toggle-effect).
 */
export function ThemeToggle({ className = "" }: Readonly<{ className?: string }>) {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  const dark = theme === "dark";
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    const next: Theme = dark ? "light" : "dark";
    const box = event.currentTarget.getBoundingClientRect();
    const root = document.documentElement.style;
    root.setProperty("--reveal-x", `${box.left + box.width / 2}px`);
    root.setProperty("--reveal-y", `${box.top + box.height / 2}px`);
    const swap = () => {
      applyTheme(next);
      remember(next);
      flushSync(() => setTheme(next));
    };
    if (typeof document.startViewTransition === "function" && !calm()) document.startViewTransition(swap);
    else swap();
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to the light theme" : "Switch to the dark theme"}
      title={dark ? "Light theme" : "Dark theme"}
      className={`grid size-10 shrink-0 place-items-center rounded-full border border-line-strong text-ink transition hover:border-ink active:scale-95 ${className}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5">
        <circle cx="12" cy="12" r="9" className="fill-none stroke-current" strokeWidth="1.8" />
        <path d="M12 6.5a5.5 5.5 0 0 1 0 11z" className={`fill-current transition-transform duration-500 ease-in-out ${dark ? "rotate-180" : ""}`} style={{ transformOrigin: "12px 12px" }} />
      </svg>
    </button>
  );
}

/**
 * The 007 Detective logo, drawn in the text colour: black on the light theme, white on the dark one. `mark` leaves out the
 * word Detective.
 */
export function Logo({ className = "", mark = false }: Readonly<{ className?: string; mark?: boolean }>) {
  const mask = `url(${mark ? markUrl : logoUrl})`;
  return (
    <span
      role="img"
      aria-label={mark ? "007" : "007 Detective"}
      className={`block bg-ink ${mark ? "aspect-[256/82]" : "aspect-[258/113]"} ${className}`}
      style={{ maskImage: mask, WebkitMaskImage: mask, maskSize: "contain", maskRepeat: "no-repeat", maskPosition: "center" }}
    />
  );
}
