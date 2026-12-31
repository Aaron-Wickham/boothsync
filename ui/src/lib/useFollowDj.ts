/** An area is to follow the DJ: where they are now, after they have been looked for on that camera if nobody has. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Area, Project } from "../api/types";
import { goneBy } from "./areas";
import { describeError } from "./errors";
import { shownNow } from "./grading";
import { djIn } from "./liveColour";
import { recordingTime } from "./originalPlayer";

const AGAIN_MS = 1500;

export interface FollowDj {
  /** what to say under the switch */
  note: string | null;
  busy: boolean;
  toggle: () => void;
}

/** `area`: the one being changed, `which` one it is (another: what was asked for the last one is dropped); `put`: saves it with what changed; `everywhere`: it is drawn on every camera, not only the one on screen. */
export function useFollowDj(project: Project, area: Area | undefined, which: string, put: (label: string, a: Area) => void, everywhere: boolean): FollowDj {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef({ area, put });
  live.current = { area, put };
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
      setNote(null);
      setBusy(false);
    },
    [which],
  );

  const toggle = useCallback(async () => {
    const mine = ++run.current;
    const over = () => mine !== run.current;
    const say = (text: string | null, still = false) => {
      if (over()) return;
      setNote(text);
      setBusy(still);
    };
    const on = shownNow();
    const cam = on && project.cameras.find((c) => c.recordings.some((r) => r.id === on.rec));
    const video = on?.canvas.previousElementSibling;
    const following = !!live.current.area?.follow;
    if (!on || !cam || !(video instanceof HTMLVideoElement)) {
      // nothing to go by: it can still be let go, where it was put
      if (following && live.current.area) live.current.put("Stop an area following the DJ", { ...live.current.area, follow: null });
      return say(following ? null : "Go to where a camera shows the DJ first.");
    }
    say(null, true);
    try {
      for (let asked = false; ; ) {
        try {
          const t = recordingTime(video);
          const found = await api.djAt(project.id, on.rec, t);
          const [x, y] = djIn(video, [found.x, found.y], t).map((v) => Math.round(v * 1e4) / 1e4);
          const now = live.current.area;
          if (over() || !now) return;
          if (following) {
            const [gx, gy] = goneBy(now, [x, y]);
            const at = (v: number) => Math.round(Math.min(1.5, Math.max(-0.5, v)) * 1e4) / 1e4;
            live.current.put("Stop an area following the DJ", { ...now, x: at(now.x + gx), y: at(now.y + gy), follow: null });
            return say(null);
          }
          live.current.put("Make an area follow the DJ", { ...now, follow: [x, y] });
          say(null);
          // the area is on the other cameras too, and stands still there until the DJ has been found
          const others = !everywhere ? [] : project.cameras.filter((c) => c.id !== cam.id && c.recordings.length);
          const asked = await Promise.allSettled(others.map((c) => api.findPeople(project.id, c.id)));
          const not = others.filter((_, i) => asked[i].status === "rejected").map((c) => c.label);
          return say(not.length ? `Couldn't look for the DJ on ${not.join(", ")}. Turn it off and on to try again.` : null);
        } catch (e) {
          const why = e instanceof ApiError ? e.code : "";
          if (following && live.current.area && !over()) {
            live.current.put("Stop an area following the DJ", { ...live.current.area, follow: null });
            return say(null);
          }
          if (why === "no_dj") return say(`The DJ is never seen on ${cam.label}.`);
          if (why !== "no_people") throw e;
        }
        if (over()) return;
        if (!asked) {
          const { no_proxy } = await api.findPeople(project.id, cam.id);
          if (no_proxy.includes(on.rec)) return say(`${cam.label} has no preview yet. Try again when it has.`);
          asked = true;
        }
        say(`Looking for the DJ on ${cam.label}…`, true);
        const { people } = await api.getFraming(project.id);
        // not being looked for any more, and not found: it failed, or was canceled
        if (people[cam.id] !== "done" && people[cam.id] !== "running") return say(`Couldn't look for the DJ on ${cam.label}. Try again.`);
        if (people[cam.id] !== "done") await new Promise((r) => setTimeout(r, AGAIN_MS));
        if (over()) return;
      }
    } catch (e) {
      say(describeError(e, "Couldn't find where the DJ is. Try again."));
    }
  }, [project, everywhere]);
  return { note, busy, toggle: () => void toggle() };
}
