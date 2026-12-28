/**
 * The videos waiting to be saved, from every project (engine api/export_queue.py): read when the engine says the list
 * changed, with each one's progress from its job as it runs.
 */
import { useCallback, useMemo, useRef, useState, useEffect } from "react";
import { exportsApi } from "../api/client";
import type { ExportItem, ExportQueue, Job } from "../api/types";
import { useEngineEvents } from "./engine";

export const NO_EXPORTS: ExportQueue = { paused: false, items: [] };

export interface Exports extends ExportQueue {
  /** the jobs of those waiting and under way */
  jobs: Job[];
  /** take a change's answer: the list after it */
  apply: (change: Promise<ExportQueue>) => Promise<void>;
}

export function useExports(): Exports {
  const [queue, setQueue] = useState<ExportQueue>(NO_EXPORTS);
  const [live, setLive] = useState<Record<string, Job>>({});
  const seq = useRef(0);

  const take = useCallback(async (read: Promise<ExportQueue>) => {
    const mine = ++seq.current;
    const got = await read;
    if (mine !== seq.current || !got) return;
    setQueue(got);
    setLive({});
  }, []);
  const refetch = useCallback(() => void Promise.resolve().then(() => take(exportsApi.list())).catch(() => {}), [take]);
  useEffect(refetch, [refetch]);

  useEngineEvents((e) => {
    if (e.type === "exports" || e.type === "reconnected") refetch();
    else if (e.type === "job" && e.job.export) setLive((cur) => ({ ...cur, [e.job.id]: e.job }));
  });

  // a change that was refused is said by the caller; the list is read again either way
  const apply = useCallback(
    async (change: Promise<ExportQueue>) => {
      try {
        await take(change);
      } catch (e) {
        refetch();
        throw e;
      }
    },
    [take, refetch],
  );

  return useMemo(() => {
    const items = queue.items.map((i): ExportItem => (i.job && live[i.job.id] ? { ...i, job: live[i.job.id] } : i));
    const jobs = items.flatMap((i) => (i.job && (i.job.status === "queued" || i.job.status === "running") ? [i.job] : []));
    return { paused: queue.paused, items, jobs, apply };
  }, [queue, live, apply]);
}
