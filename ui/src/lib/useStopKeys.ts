/** Space, K or Esc while a preview sound plays stops it, like anything else that plays (never the set starting over it). */
import { useEffect } from "react";
import { usePlayKey } from "./playKey";
import { isTyping } from "./shortcuts";

export function useStopKeys(playing: boolean, stop: () => void): void {
  usePlayKey(playing ? stop : null);
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.code !== "KeyK" && e.key !== "Escape") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [playing, stop]);
}
