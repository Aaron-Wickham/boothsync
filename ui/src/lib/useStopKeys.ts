/** Space, K or Esc while a preview sound plays stops it, like anything else that plays (never the set starting over it). */
import { useEffect, useRef } from "react";
import { isTyping } from "./shortcuts";

export function useStopKeys(playing: boolean, stop: () => void): void {
  // Space came down: its own key-up would press the focused button again
  const swallow = useRef<(() => void) | null>(null);
  useEffect(() => () => swallow.current?.(), []);
  useEffect(() => {
    if (!playing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== " " && e.code !== "KeyK" && e.key !== "Escape") || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTyping(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === " ") {
        const onUp = (up: KeyboardEvent) => {
          if (up.key !== " ") return;
          up.preventDefault();
          swallow.current?.();
        };
        swallow.current?.();
        window.addEventListener("keyup", onUp, true);
        swallow.current = () => {
          window.removeEventListener("keyup", onUp, true);
          swallow.current = null;
        };
      }
      stop();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [playing, stop]);
}
