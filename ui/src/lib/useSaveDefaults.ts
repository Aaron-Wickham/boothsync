import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";

export type DefaultsState = "idle" | "saving" | "saved" | "failed";

export interface SaveDefaults {
  state: DefaultsState;
  /** "Use these settings for new projects": Energy and effects of this project become the defaults (not undoable, not a project change) */
  save: () => void;
}

/** The saved line stays for the rest of the session (no confirm: the next save overwrites it). */
export function useSaveDefaults(projectId: string, speak: (text: string) => void): SaveDefaults {
  const [state, setState] = useState<DefaultsState>("idle");
  const id = useRef(projectId);
  id.current = projectId;
  const talk = useRef(speak);
  talk.current = speak;
  const busy = useRef(false);
  useEffect(() => setState("idle"), [projectId]);
  const save = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    const mine = id.current;
    setState("saving");
    api.saveDefaultsFromProject(mine).then(
      () => {
        busy.current = false;
        if (id.current !== mine) return;
        setState("saved");
        talk.current("Saved for new projects.");
      },
      () => {
        busy.current = false;
        if (id.current !== mine) return;
        setState("failed");
        talk.current("Not saved. Try again.");
      },
    );
  }, []);
  return useMemo(() => ({ state, save }), [state, save]);
}
