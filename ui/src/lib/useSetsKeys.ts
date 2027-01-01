/** The Sets step's keys (the list people see is lib/shortcuts). */
import { useEffect, useMemo, useRef } from "react";
import type { EventSetView } from "../api/types";
import { topLayerOpen } from "../ui/layers";
import { usePlayKey } from "./playKey";
import { clickedControl, controlKeeps } from "./shortcuts";
import { coverageEdges, nextEdge, type LaneInfo } from "./timeline";
import type { TimelinePlayback } from "./useTimelinePlayback";

const J_BACK_S = 5;
const ZOOM_STEP = 2;
const FAR_FRAMES = 5;
const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];

interface Inputs {
  playback: TimelinePlayback;
  lanes: LaneInfo[];
  sets: EventSetView[];
  duration: number;
  history: { undoLabel: string | null; redoLabel: string | null; undo: () => void; redo: () => void };
  add: () => void;
  /** deletes the set that is open; null when it can't be */
  remove: (() => void) | null;
  maximised: string | null;
  restore: () => void;
}

export function useSetsKeys(inputs: Inputs) {
  const { lanes, sets, duration } = inputs;
  const edges = useMemo(() => [...new Set([...coverageEdges(lanes, duration), ...sets.flatMap((s) => [s.start, s.end])])].sort((a, b) => a - b), [lanes, sets, duration]);
  const keys = useRef({ ...inputs, edges });
  keys.current = { ...inputs, edges };
  usePlayKey(inputs.playback.toggle);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (topLayerOpen()) return;
      const k = keys.current;
      const { playhead, seekTo, play, pause, fit, zoomAtPlayhead, live } = k.playback;
      if (e.key === "Escape") return k.maximised ? k.restore() : undefined;
      if (controlKeeps(e)) return;
      const done = (act: () => void) => {
        e.preventDefault();
        act();
      };
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ") {
        if (e.shiftKey ? k.history.redoLabel : k.history.undoLabel) done(e.shiftKey ? k.history.redo : k.history.undo);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // a control reached with Tab keeps the arrows (a slider's, a row of choices'); the ruler is the playhead's own
      const focus = document.activeElement;
      const own = focus instanceof HTMLElement && focus !== document.body && !focus.closest(".tl-ruler") && !clickedControl(focus) && focus.matches("[role='slider'], input");
      if (ARROWS.includes(e.key) && own) return;
      const t = playhead.get();
      const { start, end } = live.current.extent;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowRight":
          return done(() => seekTo(t + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? FAR_FRAMES : 1) * live.current.frame));
        case "ArrowUp":
        case "ArrowDown": {
          const to = nextEdge(k.edges, t, e.key === "ArrowUp" ? -1 : 1);
          return done(() => to !== null && seekTo(to));
        }
        case "Home":
          return done(() => seekTo(e.shiftKey ? 0 : start));
        case "End":
          return done(() => seekTo(e.shiftKey ? k.duration : end));
        case "Delete":
        case "Backspace":
          return k.remove && !e.repeat ? done(k.remove) : undefined;
        case "=":
        case "+":
          return done(() => zoomAtPlayhead(ZOOM_STEP));
        case "-":
          return done(() => zoomAtPlayhead(1 / ZOOM_STEP));
        case "\\":
          return done(fit);
      }
      if (e.shiftKey || e.repeat) return;
      if (e.code === "KeyS") done(k.add);
      else if (e.code === "KeyK") done(() => pause());
      else if (e.code === "KeyL") done(() => void play());
      else if (e.code === "KeyJ") done(() => seekTo(t - J_BACK_S));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
