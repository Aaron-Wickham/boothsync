import type { Fps } from "../api/types";
import { shown } from "./setClock";

/**
 * Drop-frame timecode `HH:MM:SS;FF` for 30000/1001 and 60000/1001 (what Premiere shows and the
 * phase-3 XML carries); non-drop `HH:MM:SS:FF` for every other rate.
 */
export function formatTimecode(seconds: number, fps: Fps): string {
  const rate = fps.num / fps.den;
  const nominal = Math.round(rate);
  let frames = Math.max(0, Math.floor(seconds * rate + 1e-3));
  const drop = fps.den === 1001 && fps.num === 30000 ? 2 : fps.den === 1001 && fps.num === 60000 ? 4 : 0;

  if (drop > 0) {
    const perMin = nominal * 60 - drop;
    const per10Min = nominal * 600 - drop * 9;
    const tens = Math.floor(frames / per10Min);
    const rest = frames % per10Min;
    frames += 9 * drop * tens;
    if (rest > drop) frames += drop * Math.floor((rest - drop) / perMin);
  }

  const ff = frames % nominal;
  const totalSeconds = Math.floor(frames / nominal);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hh = Math.floor(totalSeconds / 3600);
  const mm = Math.floor(totalSeconds / 60) % 60;
  const ss = totalSeconds % 60;
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}${drop ? ";" : ":"}${pad(ff)}`;
}

/** `-H:MM:SS.mmm`; the sign appears only when negative. */
export function formatOffset(seconds: number): string {
  const ms = Math.round(Math.abs(seconds) * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  const milli = ms % 1000;
  const sign = seconds < 0 && ms > 0 ? "-" : "";
  return `${sign}${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(milli).padStart(3, "0")}`;
}

/**
 * A start time as people type it: `-M:SS.s` (`-H:MM:SS.s` from an hour), to the tenth. `exact` keeps the
 * milliseconds a more precise time has ("0:07.25"), so what is confirmed is what is saved.
 */
export function formatStart(seconds: number, exact = false): string {
  const ms = exact ? Math.round(Math.abs(seconds) * 1000) : Math.round(Math.abs(seconds) * 10) * 100;
  const frac = String(ms % 1000).padStart(3, "0").replace(/0{1,2}$/, "");
  return `${seconds < 0 && ms > 0 ? "-" : ""}${formatDuration(Math.floor(ms / 1000))}.${frac}`;
}

/** Accepts `-H:MM:SS.mmm`, `-M:SS.mmm` or plain seconds (a leading + is fine). Null when unparseable. */
export function parseOffset(text: string): number | null {
  const m = /^([+-])?(\d+(?::\d{1,2}){0,2})(\.\d+)?$/.exec(text.trim());
  if (!m) return null;
  const parts = m[2].split(":").map(Number);
  // minutes and seconds fields must be below 60 when a larger unit is present
  for (let i = 1; i < parts.length; i++) if (parts[i] >= 60) return null;
  const secs = parts.reduce((acc, p) => acc * 60 + p, 0) + (m[3] ? Number(m[3]) : 0);
  return m[1] === "-" ? -secs : secs;
}

/** `M:SS.d` (`H:MM:SS.d` from an hour): a place in the music on the set's clock (lib/setClock), to the tenth. */
export function formatClock(t: number): string {
  const seconds = shown(t);
  const tenths = Math.round(Math.abs(seconds) * 10);
  const s = Math.floor(tenths / 10);
  return `${seconds < 0 && tenths > 0 ? "\u2212" : ""}${formatDuration(s)}.${tenths % 10}`;
}

/** `M:SS`, its fraction dropped: a place in the music, for lists and sentences. */
export function formatPlace(t: number): string {
  const at = shown(t);
  const s = Math.trunc(at + Math.sign(at) * 1e-6); // half a second before the set is 0:00, not −0:01
  return s < 0 ? `\u2212${formatDuration(-s)}` : formatDuration(s);
}

/** `M:SS` (or `H:MM:SS` from an hour) rounded to the second: for summaries where milliseconds are noise. */
export function formatDuration(seconds: number): string {
  const t = Math.round(Math.max(0, seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor(t / 60) % 60;
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** A project's frame rate before it has one. */
export const DEFAULT_FPS: Fps = { num: 30, den: 1 };
