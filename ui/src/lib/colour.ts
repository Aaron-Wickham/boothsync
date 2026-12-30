/**
 * Colour in the app: the project's colour view (engine api/colour.py), and what to say about it. The pictures themselves are coloured by lib/liveColour.ts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { colourApi } from "../api/client";
import type { CameraColour, ColourSettings, ExportView } from "../api/types";
import { useEngineEvents, useEngineLost } from "./engine";

export const isLog = (c: CameraColour) => c.name !== null;

/** Normal brightness, in more colours than ordinary video holds. */
export const isWide = (p: string | null) => p === "sdr_2020" || p === "sdr_p3";

/** What to say about the picture a camera filmed. */
export function filmedText(c: CameraColour): string {
  if (isLog(c)) return "Filmed flat (log). BoothSync adds the normal color back.";
  if (c.profile === "hdr_hlg" || c.profile === "hdr_pq") return "Filmed in HDR. BoothSync makes it normal color.";
  if (isWide(c.profile)) return "Filmed in wide color. BoothSync makes it normal color.";
  if (c.profile === "graded") return "It has its look already. Only its brightness is matched.";
  return "Filmed in normal color.";
}

/** The same in a word or two, for a camera's row: "GP-Log · tested". `ask`: it needs an answer. */
export function filmedValue(c: CameraColour): { say: string; ask: boolean } {
  if (c.ask) return { say: "Needs an answer", ask: true };
  if (c.found) return { say: "Color to add", ask: true };
  if (c.stale) return { say: "Preview to update", ask: true };
  if (isLog(c)) return { say: `${c.name ?? "Log"} · ${c.own_file ? "your file" : c.tested ? "tested" : c.approximate ? "approximate" : "exact"}`, ask: false };
  if (c.profile === "hdr_hlg" || c.profile === "hdr_pq") return { say: "HDR", ask: false };
  return { say: isWide(c.profile) ? "Wide color" : c.profile === "graded" ? "Graded" : "Normal", ask: false };
}

export interface ColourHook {
  /** null until the engine answers (or when it can't) */
  view: ColourSettings | null;
  /** a change is on its way */
  busy: boolean;
  /** it could not be read, and there is nothing from before to show */
  failed: boolean;
  /** Run a change that answers the view. Resolves whether the engine took it. */
  run: (change: (id: string) => Promise<ColourSettings>) => Promise<boolean>;
  refetch: () => void;
  /** Auto grade at work, also while its panel is closed: a control moved now would be saved over what comes back */
  auto: "grade" | "remove" | "light" | null;
  setAuto: (doing: ColourHook["auto"]) => void;
}

/** `run` for an undo step: a change to something that was removed (404) is thrown, so the history lets the step go. */
export const runOrGone = (run: ColourHook["run"]): ColourHook["run"] => async (change) => {
  let gone: unknown = null;
  const ok = await run(async (id) => {
    try {
      return await change(id);
    } catch (e) {
      if ((e as { status?: number } | null)?.status === 404) gone = e;
      throw e;
    }
  });
  if (gone) throw gone;
  return ok;
};

/** The project's colour; read again when the project changes (another screen, the previews being made). */
export function useColour(projectId: string, exportView?: ExportView | null): ColourHook {
  const [view, setView] = useState<ColourSettings | null>(null);
  /** the changes on their way */
  const [out, setOut] = useState(0);
  const [failed, setFailed] = useState(false);
  const [auto, setAuto] = useState<ColourHook["auto"]>(null);
  const lost = useEngineLost(); // the app says so in one place; read again once it is back
  const seq = useRef(0);
  /** the last request whose answer is on screen, and the last change that answered */
  const shown = useRef(0);
  const answered = useRef(0);
  /** the last read asked for */
  const asked = useRef(0);
  const now = useRef({ projectId, has: false });
  if (now.current.projectId !== projectId) now.current = { projectId, has: false };
  const refetch = useCallback(() => {
    const mine = (asked.current = ++seq.current);
    Promise.resolve()
      .then(() => colourApi.get(projectId))
      .then(
        (v) => {
          if (now.current.projectId !== projectId) return;
          // asked again meanwhile: the newer answer is the one, unless there is nothing on screen yet
          if (mine !== seq.current && now.current.has) return;
          now.current.has = !!v;
          shown.current = mine;
          setView(v ?? null);
          setFailed(false);
        },
        () => mine === seq.current && now.current.projectId === projectId && setFailed(true), // what is shown stays
      );
  }, [projectId]);
  const matched = exportView ? `${exportView.colour.on}:${exportView.colour.reference_id}:${exportView.colour.strength}` : "";
  useEffect(refetch, [refetch, matched]);
  useEngineEvents((e) => {
    if (e.type === "reconnected" || (e.type === "project_changed" && e.project_id === projectId)) refetch();
    // an area may follow the DJ on a camera they have just been found on
    else if (e.type === "job" && e.job.kind === "people" && e.job.status === "done" && e.job.project_id === projectId) refetch();
  });
  const run = useCallback<ColourHook["run"]>(
    async (change) => {
      const mine = ++seq.current;
      setOut((n) => n + 1);
      try {
        const v = await change(projectId);
        if (now.current.projectId !== projectId) return true; // it was the project left meanwhile
        // its own answer always shows: the refetch the change itself set off may still be on its way
        if (mine > answered.current) {
          answered.current = mine;
          now.current.has = !!v;
          setView(v);
          setFailed(false);
          if (shown.current > mine) refetch(); // a later read was here first, and may hold more than this
        } else refetch(); // a later change answered first, perhaps without this one in it
        return true;
      } catch {
        if (now.current.projectId !== projectId) return false;
        // it passed a read, whose answer is then left out, and brought none itself: ask again
        if (mine === seq.current && asked.current > shown.current) refetch();
        return false;
      } finally {
        setOut((n) => n - 1);
      }
    },
    [projectId, refetch],
  );
  return { view, busy: out > 0, failed: failed && !view && !lost, run, refetch, auto, setAuto };
}
