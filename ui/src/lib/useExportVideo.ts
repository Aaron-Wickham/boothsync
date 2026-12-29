/**
 * What the full set's video (or the clips', which share one) is made as: the engine's view of it, and changing it.
 * A change shows at once and is saved behind it, newest last: quick changes in a row become one save. `save` is how
 * the set's is stored (with the export settings, so undo has it); without it the recipe is stored on its own.
 * The clips' has no such history, so each change is a step of the screen's own (settingSteps.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, isAborted, videoApi } from "../api/client";
import type { Recipe, VideoFor, VideoView } from "../api/types";
import { changeErrorText, type ErrorWords } from "./exportPanel";
import { useSettingSteps } from "./settingSteps";
import { useAbortScope } from "./useAbortScope";

export interface ExportVideo {
  /** null until the first answer */
  view: VideoView | null;
  /** as picked, also while it saves */
  recipe: Recipe | null;
  /** the first read failed */
  failed: boolean;
  /** a change that wasn't taken */
  error: ErrorWords | null;
  /** what the file comes to is on its way */
  waiting: boolean;
  /** each change is made on top of the ones still saving */
  change: (f: (r: Recipe) => Recipe) => void;
  refetch: () => Promise<void>;
  /** once every change is stored: true, or false when the last one wasn't taken. A save waits for it. */
  settled: () => Promise<boolean>;
}

export const sameRecipe = (a: Recipe | null, b: Recipe | null) => JSON.stringify(a) === JSON.stringify(b);

/** every place that shows a video's settings, told when an undo changed them behind its back */
const watching = new Set<(projectId: string) => void>();
export const videoChanged = (projectId: string) => watching.forEach((w) => w(projectId));

export function useExportVideo(projectId: string, which: VideoFor, { from, save }: { from?: string; save?: (r: Recipe) => Promise<boolean> } = {}): ExportVideo {
  const [view, setView] = useState<VideoView | null>(null);
  const [draft, setDraft] = useState<Recipe | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<ErrorWords | null>(null);
  const [waiting, setWaiting] = useState(false);
  const scope = `${projectId}:${which}`;
  const at = useRef(scope);
  at.current = scope;
  const steps = useSettingSteps();
  const now = useRef({ view, save, steps });
  now.current = { view, save, steps };
  /** the newest pick, until the engine has it */
  const wanted = useRef<Recipe | null>(null);
  /** the last one it took, until the view that has it is here */
  const taken = useRef<Recipe | null>(null);
  const saving = useRef(false);
  const storing = useRef<Promise<boolean>>(Promise.resolve(true));
  const asked = useRef(0);
  const read = useAbortScope(scope);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    setWaiting(true);
    try {
      const v = await Promise.resolve().then(() => read(() => videoApi.get(projectId, which)));
      if (mine !== asked.current || at.current !== `${projectId}:${which}`) return;
      setView(v);
      setFailed(false);
      if (!saving.current) {
        taken.current = null;
        setDraft(null);
      }
    } catch (e) {
      if (mine === asked.current && !isAborted(e)) setFailed(true);
    } finally {
      if (mine === asked.current) setWaiting(false);
    }
  }, [projectId, which, read]);

  useEffect(() => {
    setView(null);
    setDraft(null);
    setError(null);
    setFailed(false);
    wanted.current = null;
    taken.current = null;
  }, [scope]);
  useEffect(() => {
    const look = (id: string) => void (id === projectId && !saving.current && load());
    watching.add(look);
    return () => void watching.delete(look);
  }, [projectId, load]);
  const loadNow = useRef(load);
  loadNow.current = load;
  // read at first, and when something it is worked out from changed (the settings, an undo, the set's length)
  useEffect(() => {
    if (!saving.current) void load();
  }, [load, from]);

  const store = useCallback(async () => {
    const mine = at.current;
    let ok = true;
    saving.current = true;
    setWaiting(true);
    try {
      while (wanted.current && mine === at.current) {
        const next = wanted.current;
        if (now.current.save) {
          if (!(await now.current.save(next))) throw new ApiError(0, "refused", "");
        } else {
          const was = taken.current ?? now.current.view?.recipe ?? next;
          const back = (r: Recipe) => async () => {
            await videoApi.put(projectId, which, r);
            videoChanged(projectId);
            return true;
          };
          await now.current.steps.change("Change the video", async () => {
            const v = await videoApi.put(projectId, which, next);
            if (mine === at.current) setView(v);
            return { undo: back(was), redo: back(next) };
          });
        }
        if (mine === at.current) taken.current = next;
        if (wanted.current === next) wanted.current = null;
      }
    } catch (e) {
      ok = false;
      if (mine === at.current) {
        wanted.current = null;
        setDraft(taken.current); // off the screen at once: the read below may fail too
        setError(e instanceof ApiError && e.code !== "refused" ? changeErrorText(e) : { text: "Couldn't save that change. Try again.", raw: null });
      }
    } finally {
      saving.current = false;
    }
    void loadNow.current(); // another project's by now: its first read waited for this save
    return ok;
  }, [projectId, which]);

  const settled = useCallback(() => (saving.current ? storing.current : Promise.resolve(true)), []);

  const change = useCallback(
    (f: (r: Recipe) => Recipe) => {
      const was = wanted.current ?? taken.current ?? now.current.view?.recipe;
      if (!was) return;
      const next = f(was);
      if (sameRecipe(next, was)) return;
      wanted.current = next;
      setDraft(next);
      setError(null);
      if (!saving.current) storing.current = store();
    },
    [store],
  );

  return { view, recipe: draft ?? view?.recipe ?? null, failed: failed && !view, error, waiting, change, refetch: load, settled };
}
