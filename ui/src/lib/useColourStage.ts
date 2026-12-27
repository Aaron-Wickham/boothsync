/** The Colour step's stage: which level is graded, which camera is large, Before / After / Split, and a spot being picked in the picture. */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Area } from "../api/types";
import type { Level } from "./colourLevel";
import { setStage, type Compare } from "./liveColour";
import { topLayerOpen } from "../ui/layers";
import { controlKeeps } from "./shortcuts";

/** A click on the picture is waited for: what it is for, and what to do with the colour there (0 to 1, as filmed). */
export interface Picking {
  what: "white" | "colour";
  done: (at: { rec: string; of: "preview" | "original"; rgb: [number, number, number] }) => void;
}

/** The area whose shape is on the picture, to be moved by hand. */
export interface Shaping {
  area: Area;
  onDrag: (a: Area) => void;
  onCommit: (a: Area) => void;
}

export interface ColourStage {
  level: Level;
  setLevel: (l: Level) => void;
  /** the camera picked; null on the other levels, where the picture follows the cuts */
  camera: string | null;
  pickCamera: (id: string) => void;
  compare: Compare;
  setCompare: (c: Compare) => void;
  /** what shows now: Before while B is held */
  showing: Compare;
  warn: boolean;
  setWarn: (on: boolean) => void;
  picking: Picking | null;
  setPicking: (p: Picking | null) => void;
  shaping: Shaping | null;
  setShaping: (s: Shaping | null) => void;
}

/** `on`: the step is showing. `airNow`: the camera to start on when Camera is chosen before any camera was. */
export function useColourStage(on: boolean, projectId: string, airNow: () => string | null): ColourStage {
  const [level, setLevelOnly] = useState<Level>("set");
  const [picked, setPicked] = useState<string | null>(null);
  const [compare, setCompare] = useState<Compare>("after");
  const [held, setHeld] = useState(false);
  const [warn, setWarn] = useState(false);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [shaping, setShaping] = useState<Shaping | null>(null);
  const [at, setAt] = useState(projectId);
  if (at !== projectId) {
    setAt(projectId);
    setLevelOnly("set");
    setPicked(null);
    setPicking(null);
  }
  if (!on && (picking || held)) {
    setPicking(null);
    setHeld(false);
  }
  const pickCamera = useCallback((id: string) => {
    setPicked(id);
    setLevelOnly("camera");
    setPicking(null);
  }, []);
  const setLevel = useCallback(
    (l: Level) => {
      if (l === "camera") setPicked(airNow() ?? picked);
      setLevelOnly(l);
      setPicking(null);
    },
    [airNow, picked],
  );
  const showing: Compare = held ? "before" : compare;
  const camera = level === "camera" ? picked : null;
  // another camera came up large: it is drawn again, for a split only the large picture has
  useEffect(() => {
    setStage(on ? { compare: showing, warn } : { compare: "after", warn: false });
  }, [on, showing, warn, camera]);
  useEffect(() => () => setStage({ compare: "after", warn: false }), []);
  useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== "KeyB" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || topLayerOpen() || controlKeeps(e)) return;
      e.preventDefault();
      setHeld(true);
    };
    const up = (e: KeyboardEvent) => e.code === "KeyB" && setHeld(false);
    const gone = () => setHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", gone);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", gone);
    };
  }, [on]);
  return useMemo(
    () => ({ level, setLevel, camera, pickCamera, compare, setCompare, showing, warn, setWarn, picking, setPicking, shaping, setShaping }),
    [level, setLevel, camera, pickCamera, compare, showing, warn, picking, shaping],
  );
}
