import "@fontsource-variable/hanken-grotesk";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource/spline-sans-mono/400.css";
import "@fontsource/spline-sans-mono/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./tokens.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Entry } from "./Entry.tsx";
import { applyTheme, initialTheme } from "./theme.tsx";

// Before the first paint, so that a dark page never flashes white.
applyTheme(initialTheme());

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Entry />
    </StrictMode>,
  );
}
