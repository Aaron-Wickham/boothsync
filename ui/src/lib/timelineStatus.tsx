import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

/** What the Timeline knows that the step bar shows: undefined means not known yet (no ✓, no badge). */
export interface TimelineStatus {
  /** Drops: done when nothing needs a check; `todo` items still to check. */
  dropsProgress?: { done: boolean; todo: number };
  /** An edit exists: Cuts and Motion are done. */
  hasEdit?: boolean;
  /** The Premiere project was written and still matches the edit: Export is done. */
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
