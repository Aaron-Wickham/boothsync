/** Where the DJ was found in 360 footage, for every view that turns with them. Asking starts the look, a job of its own. */
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { Camera, Recording } from "../api/types";
import { followKey, type Followed, type Follows, type Paths } from "./aim";
import { useEngineEvents } from "./engine";
import type { Looks } from "./liveColour";

const ASKING: Followed = { status: "asking", path: null };

export function useFollows(projectId: string, wanted: Follows[]): { paths: Paths; again: (f: Follows) => void; refresh: () => void } {
  const [found, setFound] = useState<Record<string, Followed>>({});
  /** the last way found in a recording: what shows while a new view of it is asked about */
  const last = useRef(new Map<string, Followed>());
  const asked = useRef(new Map<string, number>());
  const live = useRef({ projectId, wanted });
  live.current = { projectId, wanted };
  const turn = useRef(0);

  const ask = useCallback((f: Follows, again = false) => {
    const id = live.current.projectId;
    const key = followKey(f);
    const mine = ++turn.current;
    asked.current.set(key, mine);
    const done = (r: Followed) => {
      if (live.current.projectId !== id || asked.current.get(key) !== mine) return;
      if (r.path) last.current.set(f.recId, r);
      setFound((all) => ({ ...all, [key]: r }));
    };
    api.followDj(id, f.recId, f.view, again).then(
      (r) => done({ status: r.status, path: r.path, picks: r.picks }),
      () => done({ status: "failed", path: null }),
    );
  }, []);

  useEffect(() => {
    setFound({});
    last.current.clear();
    asked.current.clear();
  }, [projectId]);
  const keys = wanted.map(followKey).join("|");
  useEffect(() => {
    for (const f of live.current.wanted) if (!asked.current.has(followKey(f))) ask(f);
  }, [projectId, keys, ask]);

  const states = useRef(new Map<string, string>());
  useEngineEvents((e) => {
    const all = () => live.current.wanted.forEach((f) => ask(f));
    if (e.type === "reconnected") return all();
    if (e.type !== "job" || e.job.project_id !== live.current.projectId || (e.job.kind !== "follow" && e.job.kind !== "proxy")) return;
    if (states.current.get(e.job.id) === e.job.status) return;
    states.current.set(e.job.id, e.job.status);
    if (e.job.status === "done" || e.job.status === "failed" || e.job.status === "cancelled") all();
  });

  const paths = useCallback<Paths>(
    (recId, view) => {
      const f = found[followKey({ recId, view })];
      if (f) return f;
      const before = last.current.get(recId);
      return before ? { status: "asking", path: before.path } : ASKING;
    },
    [found],
  );
  const again = useCallback((f: Follows) => ask(f, true), [ask]);
  /** who the DJ is was said: the way there is another */
  const refresh = useCallback(() => live.current.wanted.forEach((f) => ask(f)), [ask]);
  return useMemo(() => ({ paths, again, refresh }), [paths, again, refresh]);
}

/** Where a recording of a 360 angle looks in the program, cut by cut, and the shape of the frame; null outside of it (each angle by itself). */
export const AimContext = createContext<{ looks: (camera: Camera, recording: Recording) => Looks | null; aspect: number } | null>(null);
