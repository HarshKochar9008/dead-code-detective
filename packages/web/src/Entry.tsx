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
  const [returned, setReturned] = useState(false);
  const home = () => {
    try {
      sessionStorage.removeItem(ENTERED_KEY);
    } catch {
      // Nothing was stored, so there is nothing to forget.
    }
    setReturned(true);
    setEntered(false);
    scrollTo(0, 0);
  };
  if (entered) return <App onHome={home} />;
  const enter = () => {
    try {
      sessionStorage.setItem(ENTERED_KEY, "yes");
    } catch {
      // Without storage the game is asked for again next time, which is all that is lost.
    }
    setEntered(true);
    scrollTo(0, 0);
  };
  return (
    <div className={returned ? "page-in" : ""}>
      <Landing onEnter={enter} />
    </div>
  );
}
