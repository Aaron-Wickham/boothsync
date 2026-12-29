import { useCallback, useEffect, useReducer, useRef } from "react";
import { useToast } from "../ui/Toast";
import { api } from "../api/client";
import type { Project, SyncResult } from "../api/types";
import { describeError } from "./errors";
import { nudgeQueue, optimistic, queueBusy, type NudgeAction, type NudgeQueueState } from "./syncReview";

type Queues = Record<string, NudgeQueueState>;
const reduce = (s: Queues, a: { rec: string; action: NudgeAction }): Queues => ({ ...s, [a.rec]: nudgeQueue(s[a.rec], a.action) });

export interface NudgeQueues {
  /** What to show for a recording: the optimistic result while its queue is busy, else the stored one. */
  display: (recId: string) => SyncResult | undefined;
  state: (recId: string) => NudgeQueueState | undefined;
  nudge: (recId: string, delta: number) => void;
  retry: (recId: string) => void;
  dismiss: (recId: string) => void;
}

/**
 * One strictly serial nudge queue per recording. Each click shows at once; the API calls go one at a
 * time; a failure rolls back to the last confirmed result. A queue keeps running when the user
 * selects another recording, and what it still holds is sent when the screen closes.
 */
export function useNudgeQueues(project: Project, refetch: () => Promise<Project | null>): NudgeQueues {
  const [queues, dispatch] = useReducer(reduce, {});
  const refetching = useRef(new Set<string>());
  /** the call each queue has out */
  const out = useRef<Record<string, Promise<unknown>>>({});
  const toast = useToast();
  const last = useRef({ queues, id: project.id, toast });
  last.current = { queues, id: project.id, toast };
  useEffect(
    () => () => {
      const { queues: left, id, toast: say } = last.current;
      for (const [rec, q] of Object.entries(left)) {
        if (!q.pending.length || q.error) continue;
        const rest = q.inFlight ? q.pending.slice(1) : q.pending;
        rest
          .reduce<Promise<unknown>>((p, delta) => p.then(() => api.nudge(id, rec, delta)), Promise.resolve(q.inFlight ? out.current[rec] : null))
          .catch(() => say("Couldn't save the last nudge. Check it on Sync."));
      }
    },
    [],
  );

  useEffect(() => {
    for (const [rec, q] of Object.entries(queues)) {
      if (q.pending.length && !q.inFlight && !q.error) {
        dispatch({ rec, action: { type: "sent" } });
        const call = (out.current[rec] = api.nudge(project.id, rec, q.pending[0]));
        call.then(
          (result) => dispatch({ rec, action: { type: "ok", result } }),
          (e) => dispatch({ rec, action: { type: "fail", error: describeError(e, "Try again.") } }),
        );
      } else if (q.settling && !q.inFlight && !q.pending.length && !refetching.current.has(rec)) {
        // Keep the confirmed view until the project carries it, so nothing flickers back.
        refetching.current.add(rec);
        void refetch().finally(() => {
          refetching.current.delete(rec);
          dispatch({ rec, action: { type: "settled" } });
        });
      }
    }
    // Runs on every queue change; each branch moves the queue on, so it never repeats work.
  }, [queues, project.id, refetch]);

  const display = useCallback(
    (recId: string) => {
      const q = queues[recId];
      return queueBusy(q) ? (optimistic(q) ?? project.sync[recId]) : project.sync[recId];
    },
    [queues, project.sync],
  );

  const nudge = useCallback(
    (rec: string, delta: number) => {
      const current = display(rec);
      if (current) dispatch({ rec, action: { type: "enqueue", delta, current } });
    },
    [display],
  );

  return {
    display,
    state: (rec) => queues[rec],
    nudge,
    retry: (rec) => dispatch({ rec, action: { type: "retry" } }),
    dismiss: (rec) => dispatch({ rec, action: { type: "dismiss" } }),
  };
}
