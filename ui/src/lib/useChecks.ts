/**
 * The "To check" list at work: which lines are open and which were gone through, the one picked, and what "It's fine" and
 * "Put it back" save. What a line's own buttons do is the screen's (`act`), which has the song map, the cuts and the color.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { AnalysisData, Project } from "../api/types";
import { afterAnswer, findChecks, isChecked, type Check, type CheckSources } from "./checks";
import type { SettingSteps } from "./settingSteps";
import { edits, type Edit } from "./songMapEdit";
import type { PlayheadStore } from "./playhead";

const NONE: string[] = [];

interface Inputs extends Omit<CheckSources, "project"> {
  project: Project;
  /** nothing to check without music and a camera */
  on: boolean;
  steps: SettingSteps;
  playhead: PlayheadStore;
  seekTo: (t: number) => void;
  editMap: (e: Edit) => void;
  speak: (words: string) => void;
}

export interface ChecksApi {
  open: Check[];
  checked: Check[];
  picked: string | null;
  /** the panel was asked for */
  shown: boolean;
  setShown: (on: boolean) => void;
  /** pick a line and go to its spot; null: none */
  pick: (c: Check | null) => void;
  /** a line was answered by its own button: on to the next */
  answered: (c: Check) => void;
  fine: (c: Check) => void;
  putBack: (c: Check) => void;
  /** ⇧N: the next line after the playhead; false when there is none */
  next: () => boolean;
}

export function useChecks({ project, on, data, edit, flat, ownFiles, lanes, steps, playhead, seekTo, editMap, speak }: Inputs): ChecksApi {
  const { cameras, id } = project;
  const all = useMemo(() => (on ? findChecks({ project: { cameras }, data, edit, flat, ownFiles, lanes }) : []), [on, cameras, data, edit, flat, ownFiles, lanes]);
  const saved = project.checked ?? NONE;
  /** answers on their way, by key: shown at once, and let go once the project says the same */
  const [waiting, setWaiting] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    setWaiting((w) => {
      const left = [...w].filter(([k, fine]) => saved.includes(k) !== fine);
      return left.length === w.size ? w : new Map(left);
    });
  }, [saved]);
  const { open, checked } = useMemo(() => {
    const fine = new Set(saved);
    for (const [k, yes] of waiting) if (yes) fine.add(k); else fine.delete(k);
    return { open: all.filter((c) => !isChecked(c, fine)), checked: all.filter((c) => isChecked(c, fine)) };
  }, [all, saved, waiting]);

  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const pick = useCallback(
    (c: Check | null) => {
      setPicked(c?.key ?? null);
      if (c) seekTo(c.t);
    },
    [seekTo],
  );
  const now = useRef({ open, data });
  now.current = { open, data };
  const answered = useCallback((c: Check) => pick(afterAnswer(now.current.open, c.key)), [pick]);

  const mark = useCallback(
    (c: Check, fine: boolean) => {
      const put = (to: boolean) => async () => {
        setWaiting((w) => new Map(w).set(c.key, to));
        try {
          await api.setChecked(id, c.key, to);
          return true;
        } catch {
          setWaiting((w) => {
            const n = new Map(w);
            n.delete(c.key);
            return n;
          });
          return false;
        }
      };
      void steps.save(fine ? "It's fine" : "Put it back", put(fine), put(!fine)).then((ok) => !ok && speak("Couldn't save that. Try again."));
    },
    [id, steps, speak],
  );
  const fine = useCallback(
    (c: Check) => {
      answered(c);
      mark(c, true);
    },
    [answered, mark],
  );
  const putBack = useCallback(
    (c: Check) => {
      const a: AnalysisData | null = now.current.data;
      if (c.kind !== "drop") mark(c, false);
      else if (a) editMap(edits.unconfirmDrop(a, c.drop));
      pick(c);
    },
    [mark, editMap, pick],
  );
  const next = useCallback(() => {
    const list = now.current.open;
    const c = list.find((x) => x.t > playhead.get() + 1e-3) ?? list[0];
    if (!c) return false;
    // several at one spot: on from the picked one
    const i = list.findIndex((x) => x.key === pickedRef.current);
    const twin = i >= 0 && Math.abs(list[i].t - playhead.get()) < 0.1 ? list[i + 1] : undefined;
    pick(twin ?? c);
    setShown(true);
    return true;
  }, [playhead, pick]);
  const pickedRef = useRef(picked);
  pickedRef.current = picked;

  return useMemo(() => ({ open, checked, picked, shown, setShown, pick, answered, fine, putBack, next }), [open, checked, picked, shown, pick, answered, fine, putBack, next]);
}
