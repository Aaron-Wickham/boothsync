import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { Project, StepsView } from "../api/types";

/** What the Timeline knows that the step bar shows: undefined means not known yet (no ✓, no badge). */
export interface TimelineStatus {
  /** Drops: done when nothing needs a check; `todo` items still to check. */
  dropsProgress?: { done: boolean; todo: number };
  /** An edit exists: Cuts and Motion are done. */
  hasEdit?: boolean;
  /** The video was saved, or a Premiere project written, and still matches the edit: Export is done. */
  exportDone?: boolean;
  /** Every clip has been exported since it last changed (and there is one): Clips is done. */
  clipsDone?: boolean;
}

type SetStatus = (partial: Partial<TimelineStatus>) => void;

const NONE: TimelineStatus = {};

/** The values (read by the step bar); changes re-render only its readers. */
export const TimelineStatusContext = createContext<TimelineStatus>(NONE);
/** The stable setter (the Timeline writes through it without reading, so a write never re-renders it). */
const TimelineStatusSetContext = createContext<SetStatus>(() => {});

export const useTimelineStatus = () => useContext(TimelineStatusContext);
export const useSetTimelineStatus = () => useContext(TimelineStatusSetContext);

const same = (a: TimelineStatus, b: TimelineStatus) =>
  a.hasEdit === b.hasEdit && a.exportDone === b.exportDone && a.clipsDone === b.clipsDone && a.dropsProgress?.done === b.dropsProgress?.done && a.dropsProgress?.todo === b.dropsProgress?.todo;

/** Holds one project's Timeline status (provided by the project shell); a new project starts unknown. */
export function TimelineStatusProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const [state, setState] = useState<{ id: string; v: TimelineStatus }>({ id: projectId, v: NONE });
  if (state.id !== projectId) setState({ id: projectId, v: NONE });
  const v = state.id === projectId ? state.v : NONE;
  const set = useCallback<SetStatus>(
    (partial) =>
      setState((s) => {
        if (s.id !== projectId) return s;
        const next = { ...s.v, ...partial };
        return same(next, s.v) ? s : { id: s.id, v: next };
      }),
    [projectId],
  );
  return (
    <TimelineStatusSetContext.Provider value={set}>
      <TimelineStatusContext.Provider value={v}>{children}</TimelineStatusContext.Provider>
    </TimelineStatusSetContext.Provider>
  );
}

/** The engine's answer as the step bar reads it. */
export const statusOfSteps = (v: StepsView): TimelineStatus => ({
  dropsProgress: v.drops_todo === null ? undefined : { done: v.done.includes("drops"), todo: v.drops_todo },
  hasEdit: v.done.includes("cuts"),
  exportDone: v.done.includes("export"),
  clipsDone: v.done.includes("clips"),
});

/**
 * Keeps the step bar's marks right where the Timeline isn't: Import and Sync ask the engine, again after each change
 * to the project. On the Timeline the engine's answer only fills what the Timeline hasn't said yet.
 */
export function useEngineSteps(projectId: string, project: Project | null, onTimeline: boolean) {
  const set = useSetTimelineStatus();
  const status = useTimelineStatus();
  const now = useRef(status);
  now.current = status;
  const ready = project !== null;
  // the Timeline keeps its own facts: there, a changed project is no reason to ask again
  const changed = onTimeline ? null : project;
  useEffect(() => {
    if (!ready) return;
    let live = true;
    Promise.resolve()
      .then(() => api.getSteps(projectId))
      .then(
        (v) => {
          if (!live || !Array.isArray(v?.done)) return;
          const said = statusOfSteps(v);
          const known = Object.fromEntries(Object.entries(now.current).filter(([, x]) => x !== undefined));
          set(onTimeline ? { ...said, ...known } : said);
        },
        () => {}, // no answer: the marks stay as they were
      );
    return () => {
      live = false;
    };
  }, [projectId, changed, ready, onTimeline, set]);
}
