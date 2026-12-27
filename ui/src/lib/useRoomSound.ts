import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { Project, RoomSound, SyncResult } from "../api/types";
import { roomDelay, soundKey } from "./roomSound";
import { toMaster, toRecording } from "./syncMap";
import type { View } from "./timeline";
import { PEAKS_DEBOUNCE_MS, type MasterPeaks } from "./useMasterPeaks";

const PLACED = new Set(["ok", "needs_review", "manual"]);
const MAX_POINTS = 4000;

export interface PlacedSound {
  recId: string;
  /** its place on the music, with the recorder's distance in it (as every export has it) */
  sync: SyncResult;
  duration: number;
  /** changes when its file does (other channels) */
  key: string;
}

/** A room sound's recordings that can be heard: prepared, and lined up to the music. */
export function placedSounds(project: Pick<Project, "sync">, room: RoomSound | null): PlacedSound[] {
  if (!room) return [];
  const late = roomDelay(room);
  return room.recordings.flatMap((r) => {
    const s = project.sync[r.id];
    if (!r.proxy_path || !s || !PLACED.has(s.status)) return [];
    return [{ recId: r.id, sync: late ? { ...s, nudge_s: s.nudge_s + late } : s, duration: r.duration_s, key: soundKey(r) }];
  });
}

/** The timeline's Room row: its name, what it shows of the sound, and why it shows none. */
export interface RoomRow {
  name: string;
  spans: MasterPeaks[];
  note: string | null;
  /** the waveform couldn't be read: ask for it again */
  retry?: () => void;
}

/** The room's waveform in the part of the music that is in view, asked for again once the view settles. */
export function useRoomRow(project: Project, room: RoomSound | null, view: View, widthPx: number, open: boolean): RoomRow | null {
  const sounds = useMemo(() => placedSounds(project, room), [project, room]);
  const [got, setGot] = useState<{ spans: MasterPeaks[]; error: boolean }>({ spans: [], error: false });
  const [tries, setTries] = useState(0);
  const len = view.end - view.start;
  useEffect(() => {
    if (!open || widthPx <= 0 || len <= 0) return;
    let live = true;
    const timer = setTimeout(() => {
      const wanted = sounds.flatMap((s) => {
        const a = Math.max(0, toRecording(s.sync, view.start));
        const b = Math.min(s.duration, toRecording(s.sync, view.end));
        return b > a ? [{ s, a, b, points: Math.min(MAX_POINTS, Math.max(1, Math.round((widthPx * (b - a)) / len))) }] : [];
      });
      Promise.all(wanted.map(({ s, a, b, points }) => api.waveform(project.id, s.recId, a, b, points).then((r) => ({ peaks: r.peaks, start: toMaster(s.sync, a), end: toMaster(s.sync, b) })))).then(
        (spans) => live && setGot({ spans, error: false }),
        () => live && setGot((g) => ({ ...g, error: true })),
      );
    }, PEAKS_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [project.id, sounds, view.start, view.end, len, widthPx, open, tries]);
  const note = !room ? null : !sounds.length ? (room.recordings.some((r) => r.offline && !r.proxy_path) ? "File missing. Connect its drive." : "Not lined up yet.") : got.error ? "Waveform unavailable." : null;
  const spans = sounds.length ? got.spans : NONE;
  const name = room?.label;
  const lost = note !== null && sounds.length > 0;
  return useMemo(() => (name === undefined ? null : { name, spans, note, retry: lost ? () => setTries((n) => n + 1) : undefined }), [name, spans, note, lost]);
}
const NONE: MasterPeaks[] = [];
