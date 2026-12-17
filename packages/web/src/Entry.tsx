import { useState } from "react";
import { App } from "./App.tsx";
import { Landing } from "./landing/Landing.tsx";

/** Remembered for this tab only: a new visit starts at the front door again. */
export const ENTERED_KEY = "dcd-entered";

function hasEntered(): boolean {
  try {
    return sessionStorage.getItem(ENTERED_KEY) === "yes";
  } catch {
    return false;
  }
}

export function Entry() {
  const [entered, setEntered] = useState(hasEntered);
  if (entered) return <App />;
  const enter = () => {
    try {
      sessionStorage.setItem(ENTERED_KEY, "yes");
    } catch {
      // Without storage the game is asked for again next time, which is all that is lost.
    }
    setEntered(true);
    scrollTo(0, 0);
  };
  return <Landing onEnter={enter} />;
}
