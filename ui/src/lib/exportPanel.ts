/** The Export panel's words and limits, kept apart from the component so they read as plain rules. */
import { shown } from "./setClock";
import { ApiError } from "../api/client";
import type { AnalysisView, ExportBlockedReason, ExportSequenceFacts, ExportSettings, ExportView, LastExport, Project, RoomCamera } from "../api/types";
import { timeoutText } from "./errors";
import { COPY, mapState } from "./songMap";
import { toMaster, toRecording } from "./syncMap";
import { soundRows } from "./roomSound";

/** Where the start and end sit by default, in seconds before and after the music. */
export const ENDS_DEFAULT_S = 15;
export const FADE_DEFAULTS: Pick<ExportSettings, "picture_fade_s" | "room_fade_s" | "crossfade_s"> = { picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 };
export const FADE_MIN_S = 0.5;
export const FADE_MAX_S = 10;
export const FADE_STEP_S = 0.5;
/** Hear it: this many seconds of the room sound, ending where the music starts. */
export const HEAR_S = 10;

/** "15 s", "1.5 s". */
export const secs = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)} s`;

/** The file's name without its folders. */
export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/** The YouTube chapters .txt the engine writes beside an exported XML (engine `chapters_name`). */
export const chaptersPath = (xmlPath: string) => xmlPath.replace(/\.xml$/i, "") + " YouTube chapters.txt";

/** 0:12 or 1:02:05, to the second. */
export function clock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** A place in the music, on the set's clock (lib/setClock); the one over it is for how long something lasts. */
export function clockAt(t: number): string {
  const s = Math.round(shown(t));
  return s < 0 ? `\u2212${clock(-s)}` : clock(s);
}

/** The sizes people call by a word; any other is said as W×H. */
const SIZE_WORDS: Record<string, string> = { "7680x4320": "8K", "4096x2160": "4K", "3840x2160": "4K", "2560x1440": "1440p", "1920x1080": "1080p", "1280x720": "720p" };

/** The exported sequence in one line: "4K · 33:44". */
export function sequenceText(s: ExportSequenceFacts): string {
  const size = SIZE_WORDS[`${s.width}x${s.height}`] ?? `${s.width}×${s.height}`;
  return `${size} · ${clock(s.duration_s)}`;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The markers the XML carries: "15 songs, 23 drops"; null when it has neither. */
export function markersText(m: { songs: number; drops: number }): string | null {
  return m.songs || m.drops ? `${count(m.songs, "song")}, ${count(m.drops, "drop")}` : null;
}

/** A camera's menu line: how far its sound reaches around the music. */
export const reachText = (c: RoomCamera) => `sound from ${secs(c.lead_max_s)} before to ${secs(c.tail_max_s)} after the music`;

const placed = new Set(["ok", "needs_review", "manual"]);

/** The room camera the view uses (the chosen one, or the engine's default). */
export const roomCamera = (view: ExportView) => view.cameras.find((c) => c.camera_id === view.room_camera_id) ?? null;

/**
 * Why each of an end's buttons stopped, or why the handle moved: `less` for −, `more` for + (null when it is free).
 * The room camera is named only when its sound is what stops the handle: the cameras' picture reaches further.
 */
export function endsNotes(view: ExportView, edge: "start" | "end"): { less: string | null; more: string | null } {
  const eff = view.effective;
  const lim = view.limits;
  if (!eff || !lim) return { less: null, more: null };
  const start = edge === "start";
  const want = start ? view.settings.lead_s : view.settings.tail_s;
  const got = start ? eff.lead_s : eff.tail_s;
  const min = start ? lim.lead_min : lim.tail_min;
  const max = start ? lim.lead_max : lim.tail_max;
  const less = got <= min ? `The fades need at least ${secs(min)}.` : null;
  if (got < max || want < min) return { less, more: null };
  const room = roomCamera(view);
  const reach = (c: RoomCamera) => (start ? c.lead_max_s : c.tail_max_s);
  // the engine says it (lead_room, tail_room): a camera without sound can film on where the room sound stops
  const held = start ? lim.lead_room : lim.tail_room;
  const roomStops = !!room && (held !== undefined ? held !== null : reach(room) <= max && view.cameras.some((c) => c.has_sound && reach(c) > reach(room)));
  const moved = want > got;
  let more: string;
  if (!roomStops || !room) more = start ? "No camera has picture before this." : "No camera has picture after this.";
  else if (start) more = moved ? `${room.label}'s sound starts later: the start moved to ${secs(got)} before the music.` : `${room.label}'s sound starts here.`;
  else more = moved ? `${room.label}'s sound ends earlier: the end moved to ${secs(got)} after the music.` : `${room.label}'s sound ends here.`;
  return { less, more };
}

/** How long a fade may be: a picture or room fade no longer than the start or end (so the fades never overlap). */
export function fadeMax(view: ExportView, key: keyof typeof FADE_DEFAULTS): number {
  if (key === "crossfade_s" || !view.effective) return FADE_MAX_S;
  return Math.min(FADE_MAX_S, view.effective.lead_s, view.effective.tail_s);
}

/**
 * Hear it: the room camera's own sound over [M0 − 10 s, M0], from the recording that covers most of it, in that
 * recording's time (for `/audio`). Null when none of its placed recordings has sound there.
 */
export function roomListen(project: Project, cameraId: string, m0: number): { recId: string; start: number; end: number } | null {
  const cam = soundRows(project).find((c) => c.id === cameraId);
  if (!cam) return null;
  const w0 = m0 - HEAR_S;
  let best: { recId: string; start: number; end: number; len: number } | null = null;
  for (const r of cam.recordings) {
    const s = project.sync[r.id];
    if (!s || !placed.has(s.status) || r.media.every((m) => !m.has_audio)) continue;
    const a = Math.max(w0, toMaster(s, 0));
    const b = Math.min(m0, toMaster(s, r.duration_s));
    if (b - a > 0.5 && (!best || b - a > best.len)) best = { recId: r.id, start: toRecording(s, a), end: toRecording(s, b), len: b - a };
  }
  return best && { recId: best.recId, start: best.start, end: best.end };
}

/** What the panel and the strip say while the export can't run. */
export function blockedText(reason: ExportBlockedReason | null): { title: string; body: string; link?: "cuts" } {
  switch (reason) {
    case "no_edit":
      return { title: "Make your cut first", body: "Export takes your cut from the Cuts step.", link: "cuts" };
    case "edit_stale":
      return { title: "Update your cut first", body: "Your cut is out of date. Update it on Cuts, then export.", link: "cuts" };
    case "no_analysis":
      return { title: "Waiting for the music analysis", body: "Export can start once the music analysis is done." };
    case "no_synced_camera":
      return { title: "Sync a camera first", body: "A video needs one in time with the music." };
    case "master_offline":
      return { title: "The music is offline", body: "Reconnect its drive, then export." };
    case "music_too_short":
      return { title: "The music is too short for these fades", body: "Make the fades shorter, then export." };
    default:
      return { title: "Export isn't ready yet", body: "Make your cut first, then export.", link: "cuts" };
  }
}

/** The export waits for a music analysis that isn't coming: it failed, was canceled or is out of date. Null while one is on its way. */
export function analysisBlock(v: AnalysisView | null, project: Pick<Project, "master_audio" | "master_offline">): { title: string; body: string; action: string } | null {
  const ms = mapState(v, { masterSet: !!project.master_audio, masterOffline: project.master_offline, engineLost: false });
  const next = ms.failure?.action ?? ms.note?.action;
  if (!v || ms.live || (next !== "retry" && next !== "rerun")) return null;
  const why = ms.failure && ms.failure.text !== COPY.failed ? ms.failure.text : "Export needs it.";
  return { title: ms.failure ? "The music analysis failed" : ms.phase === "idle" ? "The music analysis was canceled" : "The music analysis is out of date", body: why, action: next === "retry" ? "Try again" : "Re-run analysis" };
}

/** A failure in plain words, and the engine's raw code and detail for a "Details" disclosure (null when the line says it all). */
export interface ErrorWords {
  text: string;
  raw: string | null;
}

const rawOf = (err: ApiError) => (err.detail ? `${err.code}: ${err.detail}` : err.code);

const EXPORT_WORDS: Record<string, string> = {
  no_edit: "Make your cut first, then export.",
  edit_stale: "Your cut is out of date. Update it on Cuts, then export.",
  no_analysis: "Wait for the music analysis to finish, then export.",
  master_offline: "The music is offline. Reconnect it, then export.",
  folder_missing: "The folder isn't there. Connect its drive, or change where it saves.",
  is_original: "That file is one of your recordings, so it stays. Change the name.",
  no_picture: "There's no picture at that moment. Is the camera's drive connected?",
  outside_video: "That moment isn't in the video now. Pick another.",
  music_too_short: "The music is too short for these fades. Make the fades shorter, then export.",
};

/** A refused or failed export: the known refusals in plain words; anything else says to try again, with Details. */
export function exportErrorText(e: unknown): ErrorWords {
  if (!(e instanceof ApiError)) return { text: "Couldn't export. Try again.", raw: e instanceof Error ? e.message : String(e) };
  if (e.code === "timeout") return { text: "The export took too long and was stopped. Try again.", raw: null };
  if (e.status === 0) return { text: "BoothSync isn't responding. Try again in a moment.", raw: null };
  if ((e.code === "no_room" || e.code === "graded_away" || e.code === "cannot_make" || e.code === "name_queued" || e.code === "cannot_queue") && e.detail) return { text: e.detail, raw: null };
  if (e.code === "graded_first") return { text: "Your edit changed while its clips were made. Export again.", raw: null };
  const known = EXPORT_WORDS[e.code];
  return known ? { text: known, raw: null } : { text: "Couldn't export. Try again.", raw: rawOf(e) };
}

/** A change the engine refused (or couldn't take): no_sound is the engine's own sentence; anything else says to try again, with Details. */
export function changeErrorText(err: ApiError): ErrorWords {
  if ((err.code === "no_sound" || err.code === "not_a_folder" || err.code === "read_only") && err.detail) return { text: err.detail, raw: null };
  const slow = timeoutText(err);
  if (slow) return { text: slow, raw: null };
  if (err.status === 0) return { text: "BoothSync isn't responding. Try again in a moment.", raw: null };
  return { text: "Couldn't save that change. Try again.", raw: rawOf(err) };
}

export type ExportKind = "video" | "premiere" | "editor";

/** The export made last among those nothing has changed since: the line at the top names it, and the panel shows its file. */
export function latestExport(view: ExportView | null, kinds: ExportKind[] = ["video", "premiere", "editor"]): ExportKind | null {
  if (!view) return null;
  const made: [ExportKind, LastExport | null | undefined][] = [
    ["video", view.video_done ? view.last_video : null],
    ["premiere", view.done ? view.last_export : null],
    ["editor", view.editor_done ? view.last_editor : null],
  ];
  let best: { kind: ExportKind; at: number } | null = null;
  for (const [kind, last] of made) {
    if (!last || !kinds.includes(kind)) continue;
    const at = Date.parse(last.at) || 0;
    if (!best || at > best.at) best = { kind, at };
  }
  return best?.kind ?? null;
}

/** The line at the top of the Export step once a file is written. */
export const EXPORTED_AS: Record<ExportKind, string> = { video: "Video saved", premiere: "Exported to Premiere", editor: "Exported for Resolve / Final Cut" };
