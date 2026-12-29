import { useEffect, useRef } from "react";

/** Shown under the panel's actions while the engine is away (the map is read-only). */
export const DROPS_ENGINE_WAIT = "Reconnecting…";

/** What the panel's keys do now. */
interface KeyActs {
  yes: () => void;
  no: () => void;
  move: (dir: 1 | -1) => void;
  dropHere: () => void;
  step: (dir: 1 | -1) => void;
  announce: (text: string) => void;
  /** the map can be walked */
  usable: boolean;
  /** engine lost: the map can't be changed */
  locked: boolean;
  /** a drop or a suggestion is open */
  has: boolean;
}

/** The Drops panel's keys (see its keyRef): Y, N, D, ⌥← ⌥→ and ⌥[ ⌥]. */
export function useDropsKeys(keyRef: { current: ((e: KeyboardEvent) => boolean) | null }, acts: KeyActs) {
  const keyActs = useRef(acts);
  keyActs.current = acts;
  useEffect(() => {
    keyRef.current = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return false;
      const k = keyActs.current;
      if (!k.usable) return false;
      if (e.altKey) {
        let act: (() => void) | null = null;
        if (e.code === "BracketLeft" || e.code === "BracketRight") act = () => k.step(e.code === "BracketRight" ? 1 : -1);
        else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && k.has) act = () => (k.locked ? k.announce(DROPS_ENGINE_WAIT) : k.move(e.key === "ArrowRight" ? 1 : -1));
        if (!act) return false;
        e.preventDefault();
        if (!e.repeat) act();
        return true;
      }
      const ours = (e.code === "KeyY" || e.code === "KeyN") && k.has ? true : e.code === "KeyD";
      if (!ours) return false;
      e.preventDefault();
      if (e.repeat) return true;
      // engine lost: Y, N and D change nothing, and say why
      if (k.locked) k.announce(DROPS_ENGINE_WAIT);
      else if (e.code === "KeyY") k.yes();
      else if (e.code === "KeyN") k.no();
      else k.dropHere();
      return true;
    };
    return () => {
      keyRef.current = null;
    };
  }, [keyRef]);
}
