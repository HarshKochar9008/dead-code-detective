import { useCallback, useState } from "react";
import { errorText } from "./api.ts";

export interface Outcome {
  ok: boolean;
  text: string;
}

/** One request that a button sends. While it runs the button is off, and afterwards its answer is shown. */
export function useAction(describe: (error: unknown) => string = errorText) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const run = useCallback(
    async (send: () => Promise<{ message: string }>, after?: () => void) => {
      setBusy(true);
      setOutcome(undefined);
      try {
        const { message } = await send();
        setOutcome({ ok: true, text: message });
      } catch (error) {
        setOutcome({ ok: false, text: describe(error) });
      } finally {
        setBusy(false);
        after?.();
      }
    },
    [describe],
  );
  return { busy, outcome, run };
}
