import { useEffect, useRef, useState } from "react";
import type { AnalysisData, EffectiveDrop } from "../../api/types";
import { SCREEN_ACTIONS, useMenuHandler } from "../../lib/appMenu";
import { beatPeriod } from "../../lib/songMap";

/** Watch every drop: plays each from 2 bars before (playFrom's pre-roll) to this many bars after. */
const WATCH_AFTER = 4;

const EPS = 1e-6;

interface Inputs {
  /** the map, when it can be walked */
  a: AnalysisData | null;
  usable: boolean;
  items: EffectiveDrop[];
  /** the open drop's place in the list, -1 for none */
  chosen: number;
  cur: EffectiveDrop | undefined;
  pick: (d: EffectiveDrop) => void;
  playing: boolean;
  onToggle: () => void;
  now: () => number;
  playFrom: (t: number) => void;
  announce: (text: string) => void;
}

export function usePlayThrough({ a, usable, items, chosen, cur, pick, playing, onToggle, now, playFrom, announce }: Inputs) {
  // ---- Play through: each drop from 2 bars before to WATCH_AFTER bars after, back to back ----
  const [watching, setWatching] = useState(false);
  const watchRef = useRef({ items, chosen, playing, now, playFrom, pick, period: 0.5, announce });
  watchRef.current = { items, chosen, playing, now, playFrom, pick, period: a ? beatPeriod(a.grid) : 0.5, announce };
  const startWatch = () => {
    if (!items.length) return;
    const first = cur ?? items[0];
    pick(first);
    playFrom(first.t);
    setWatching(true);
  };
  // the app menu's Watch Every Drop
  useMenuHandler(SCREEN_ACTIONS.watchAll, usable && items.length > 0 ? () => !watching && startWatch() : null);
  const stopWatch = () => {
    setWatching(false);
    if (playing) onToggle();
  };
  useEffect(() => {
    if (!watching) return;
    let started = false;
    /** the one playing: when it is removed, the next after it is */
    let at = -Infinity;
    const id = window.setInterval(() => {
      const w = watchRef.current;
      if (w.playing) started = true;
      else if (started) return setWatching(false); // paused by hand: the play-through ends there
      const d = w.items[w.chosen];
      if (d) at = d.t;
      if (d && w.now() < d.t + WATCH_AFTER * 4 * w.period) return;
      const next = w.items.find((x) => x.t > at + EPS);
      if (!next) {
        setWatching(false);
        return w.announce(`Played all ${w.items.length} drops.`);
      }
      w.pick(next);
      w.playFrom(next.t);
    }, 200);
    return () => window.clearInterval(id);
  }, [watching]);
  return { watching, setWatching, startWatch, stopWatch };
}
