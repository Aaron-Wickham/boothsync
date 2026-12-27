/**
 * Colour in the app: the project's colour view (engine api/colour.py) and the look drawn over the previews. The
 * look's maths is boothsync/looks.py's: a colour matrix, then a curve per channel, on the picture's own values.
 * They go over normal colour: the previews have it, or lib/liveColour.ts puts it on.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { colourApi } from "../api/client";
import type { CameraColour, ColourSettings, ExportView, LogProfileId, LookInfo } from "../api/types";
import { useEngineEvents, useEngineLost } from "./engine";

const LUMA = [0.2126, 0.7152, 0.0722];
const PIVOT = 0.42;
/** points in a look's curve */
const POINTS = 33;

/** feColorMatrix's 20 numbers for a look at `strength` (0 to 100). */
export function lookMatrix(look: LookInfo, strength: number): number[] {
  const k = strength / 100;
  const s = 1 + (look.saturation - 1) * k;
  return [0, 1, 2].flatMap((row) => [...LUMA.map((w, col) => (row === col ? s : 0) + (1 - s) * w), 0, 0]).concat([0, 0, 0, 1, 0]);
}

/** Where evenly spaced values of one channel (0 red, 1 green, 2 blue) go. */
export function lookCurve(look: LookInfo, strength: number, channel: number): number[] {
  const k = strength / 100;
  return Array.from({ length: POINTS }, (_, i) => {
    const x = i / (POINTS - 1);
    const y = x + look.bend[channel] * k * x * (1 - x);
    return Math.min(1, Math.max(0, y + look.contrast * k * 4 * y * (1 - y) * (y - PIVOT)));
  });
}

export const isPlain = (name: string, strength: number) => name === "natural" || strength === 0;

export const isLog = (c: CameraColour) => c.name !== null;

/** The maker's name on the "choose its colour file" button. */
export function maker(id: LogProfileId): string | null {
  if (id.startsWith("gp_")) return "GoPro";
  if (id.startsWith("dlog")) return "DJI";
  if (id.startsWith("slog")) return "Sony";
  if (id.startsWith("clog")) return "Canon";
  return id === "vlog" ? "Panasonic" : id === "apple_log" ? "Apple" : null;
}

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
  const refetch = useCallback(() => {
    const mine = ++seq.current;
    Promise.resolve()
      .then(() => colourApi.get(projectId))
      .then(
        (v) => {
          if (mine !== seq.current) return;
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
