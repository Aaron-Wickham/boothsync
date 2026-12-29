import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { describeError } from "./errors";
import { locateSaid, type LocateSaid } from "./missing";
import { useToast } from "../ui/Toast";

export interface Locate {
  /** The picker is open or the files are being looked for. */
  busy: boolean;
  looking: boolean;
  line: LocateSaid["line"];
  say: (line: LocateSaid["line"]) => void;
  locate: () => Promise<void>;
}

/**
 * One press of Locate…: the picker, the look, what it found. `recId`: one recording ("master": the music); without
 * it, everything that is missing. `on`: something still is; the last answer goes once nothing is.
 */
export function useLocate(projectId: string, recId: string | undefined, on: boolean, onChanged: () => Promise<unknown>, onFound?: () => void): Locate {
  const [step, setStep] = useState<"picking" | "looking" | null>(null);
  const [line, say] = useState<LocateSaid["line"]>(null);
  const toast = useToast();
  const found = useRef(false);
  const back = useRef(onFound);
  back.current = onFound;
  const still = useRef(on);
  still.current = on;
  /** Nothing is missing anymore: no line is left for the next time, and the keyboard's focus, which went with the button, goes on. */
  const settle = () => {
    say(null);
    if (found.current) back.current?.();
    found.current = false;
  };
  useEffect(() => {
    if (!on) settle();
  }, [on]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  async function locate() {
    say(null);
    setStep("picking");
    try {
      let paths: string[];
      try {
        ({ paths } = await api.pick("locate"));
      } catch (e) {
        return say({ text: describeError(e, "Couldn't open the picker. Try again.", { plainOnly: true }), refused: true });
      }
      if (!paths.length) return;
      setStep("looking");
      try {
        const answer = await api.locate(projectId, paths, recId);
        const said = locateSaid(answer, paths);
        found.current = answer.found.length > 0;
        await onChanged().catch(() => undefined); // found: the next refetch catches up
        if (said.toast) toast(said.toast);
        // the engine told every screen what changed before it answered: the warning can be gone already
        if (still.current) say(said.line);
        else settle();
      } catch (e) {
        say({ text: describeError(e, "Couldn't look there. Try again."), refused: true });
      }
    } finally {
      if (mounted.current) setStep(null);
    }
  }
  return { busy: step !== null, looking: step === "looking", line: on ? line : null, say, locate };
}
