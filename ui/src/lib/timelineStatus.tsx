import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/** What the Timeline knows that the step bar shows: undefined means not known yet (no ✓, no badge). */
export interface TimelineStatus {
  /** Drops: done when nothing needs a check; `todo` items still to check. */
  dropsProgress?: { done: boolean; todo: number };
  /** An edit exists: Cuts and Motion are done. */
  hasEdit?: boolean;
}

export interface TimelineStatusValue extends TimelineStatus {
  set(partial: Partial<TimelineStatus>): void;
}

const NONE: TimelineStatusValue = { set: () => {} };

export const TimelineStatusContext = createContext<TimelineStatusValue>(NONE);

export const useTimelineStatus = () => useContext(TimelineStatusContext);

const same = (a: TimelineStatus, b: TimelineStatus) =>
  a.hasEdit === b.hasEdit && a.dropsProgress?.done === b.dropsProgress?.done && a.dropsProgress?.todo === b.dropsProgress?.todo;

/** Holds one project's Timeline status (provided by the project shell); a new project starts unknown. */
export function TimelineStatusProvider({ projectId, children }: { projectId: string; children: ReactNode }) {
  const [state, setState] = useState<{ id: string; v: TimelineStatus }>({ id: projectId, v: {} });
  if (state.id !== projectId) setState({ id: projectId, v: {} });
  const v = state.id === projectId ? state.v : {};
  const set = useCallback(
    (partial: Partial<TimelineStatus>) =>
      setState((s) => {
        if (s.id !== projectId) return s;
        const next = { ...s.v, ...partial };
        return same(next, s.v) ? s : { id: s.id, v: next };
      }),
    [projectId],
  );
  const value = useMemo(() => ({ ...v, set }), [v, set]);
  return <TimelineStatusContext.Provider value={value}>{children}</TimelineStatusContext.Provider>;
}
