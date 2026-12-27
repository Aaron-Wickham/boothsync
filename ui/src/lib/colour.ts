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
  if (isLog(c)) return "Filmed flat (log). BoothSync adds the normal colour back.";
  if (c.profile === "hdr_hlg" || c.profile === "hdr_pq") return "Filmed in HDR. BoothSync makes it normal colour.";
  if (isWide(c.profile)) return "Filmed in wide colour. BoothSync makes it normal colour.";
  return "Filmed in normal colour.";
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
}

/** The project's colour; read again when the project changes (another screen, the previews being made). */
export function useColour(projectId: string, exportView?: ExportView | null): ColourHook {
  const [view, setView] = useState<ColourSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lost = useEngineLost(); // the app says so in one place; read again once it is back
  const seq = useRef(0);
  const now = useRef({ projectId, has: false });
  if (now.current.projectId !== projectId) now.current = { projectId, has: false };
  const refetch = useCallback(() => {
    const mine = ++seq.current;
    Promise.resolve()
      .then(() => colourApi.get(projectId))
      .then(
        (v) => {
          // asked again meanwhile: the newer answer is the one, unless there is nothing on screen yet
          if (mine !== seq.current && (now.current.has || now.current.projectId !== projectId)) return;
          now.current.has = !!v;
          setView(v ?? null);
          setFailed(false);
        },
        () => mine === seq.current && setFailed(true), // what is shown stays
      );
  }, [projectId]);
  const matched = exportView ? `${exportView.colour.on}:${exportView.colour.reference_id}:${exportView.colour.strength}` : "";
  useEffect(refetch, [refetch, matched]);
  useEngineEvents((e) => {
    if (e.type === "reconnected" || (e.type === "project_changed" && e.project_id === projectId)) refetch();
  });
  const run = useCallback<ColourHook["run"]>(
    async (change) => {
      const mine = ++seq.current;
      setBusy(true);
      try {
        const v = await change(projectId);
        if (mine === seq.current) {
          setView(v);
          setFailed(false);
        }
        return true;
      } catch {
        return false;
      } finally {
        setBusy(false);
      }
    },
    [projectId],
  );
  return { view, busy, failed: failed && !view && !lost, run, refetch };
}
