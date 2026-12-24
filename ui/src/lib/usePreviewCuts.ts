import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Clip, PeopleSamples, Project, Shot } from "../api/types";
import type { PreviewCuts } from "../components/clips/ClipPreview";
import { previewRecordings, previewShots } from "./clipPreview";
import { readPeople } from "./peopleData";
import { framingOf } from "./verticalWindow";

/**
 * What the playing card needs: the clip's own cuts (the full set's, for a clip never opened), how its cameras are
 * framed, and who is where in the recordings a cut follows. Read when it starts, so it is never out of date.
 */
export function usePreviewCuts(project: Pick<Project, "id" | "cameras" | "sync">, clip: Clip | null, setShots: Shot[]): PreviewCuts | null {
  const [got, setGot] = useState<{ id: string; cuts: PreviewCuts } | null>(null);
  const live = useRef({ project, clip, setShots });
  live.current = { project, clip, setShots };
  const id = clip?.id ?? null;
  useEffect(() => {
    setGot(null);
    const { project: p, clip: c, setShots: fromSet } = live.current;
    if (!id || !c) return;
    let on = true;
    void (async () => {
      const [view, state] = await Promise.all([c.has_edit ? api.clipEdit(p.id, id).getEdit().catch(() => null) : null, api.getFraming(p.id).catch(() => null)]);
      const shots = view?.edit?.shots ?? fromSet;
      const framing = state?.framing ?? {};
      const inside = previewShots(p, shots, c);
      const follow = previewRecordings(inside.filter((s) => framingOf(s, framing).mode === "follow"));
      const people: Record<string, PeopleSamples | null> = {};
      await Promise.all(follow.map(async (r) => void (people[r] = await api.peopleSamples(p.id, r).then(readPeople, () => null))));
      if (on) setGot({ id, cuts: { shots, framing, people } });
    })();
    return () => void (on = false);
  }, [id]);
  return got && got.id === id ? got.cuts : null;
}
