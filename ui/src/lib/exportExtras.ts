/**
 * Words and presets for the Export panel's sound and its other outputs (engine api/export_features.py): the
 * room mic's reason, mic distance, loudness, the files written beside an export, and the engine's longer
 * warnings cut to one short line (the full wording stays as the line's title and sr-only text).
 */
import type { ExportFiles, ExportSettings, LoudnessInfo, LoudnessMode, RoomMic } from "../api/types";
import { fileName } from "./exportPanel";

/** Mic distance presets (m); a saved value that isn't one shows as its own option. */
export const MIC_PRESETS = [0, 5, 10, 20];
/** Custom loudness presets (LUFS); the engine takes −30 to −6. */
export const LUFS_PRESETS = [-16, -14, -12, -9];
/** YouTube's loudness (the "YouTube" choice). */
export const YOUTUBE_LUFS = -14;

/** "−14", "−9.5", "+1.3": a number with a real minus and, for `signed`, a plus. */
export function num(n: number, digits = 1, signed = false): string {
  const r = Number(n.toFixed(digits));
  const text = Math.abs(r).toFixed(Number.isInteger(r) ? 0 : digits);
  return r < 0 ? `−${text}` : signed && r > 0 ? `+${text}` : text;
}

export const metres = (m: number) => `${num(m, 0)} m`;

/** The engine's settings with the newer keys filled in with its defaults (an older engine leaves them out). */
export function soundSettings(s: ExportSettings) {
  return {
    removePa: s.crowd_remove_pa ?? true,
    paMethod: s.crowd_pa_method ?? "subtract",
    ride: s.crowd_ride ?? true,
    loudness: (s.loudness ?? "off") as LoudnessMode,
    customLufs: s.loudness_custom_lufs ?? YOUTUBE_LUFS,
    songSequences: s.song_sequences ?? false,
    multicam: s.multicam_sequence ?? false,
    posters: s.posters ?? true,
    graded: s.graded_clips ?? false,
    codec: s.render_codec ?? "h264",
    size: s.render_size ?? "project",
    quality: s.render_quality ?? "standard",
    fps: s.fps ?? "source",
    mp3: s.mp3_quality ?? "high",
  };
}

/** One short line under a room-mic tile: what cost it most, else that it is clean. */
export function micReason(m: RoomMic | undefined): string | null {
  if (!m) return null;
  if (!m.measured) return "Not measured";
  const why = m.why[0];
  if (!why) return "Clean, steady sound";
  // the engine's measures, said plainly (its own words are the tile's tooltip)
  if (/^Clips in/.test(why)) return "Distorts in places";
  if (/rumble/i.test(why)) return "Some rumble";
  if (/level swings/i.test(why)) return "Uneven volume";
  return why;
}

/** The mix as measured, against the loudness YouTube plays at. The figures are the tooltip. */
export function loudnessLine(info: LoudnessInfo): string | null {
  if (info.measured_lufs === null) return "The mix is silent";
  const over = info.measured_lufs - YOUTUBE_LUFS;
  return Math.abs(over) < 1 ? "Now as loud as YouTube" : over < 0 ? "Now quieter than YouTube" : "Now louder than YouTube";
}

/** The tooltip under that line: where the trim lands it. */
export function loudnessTitle(info: LoudnessInfo, mode: LoudnessMode): string {
  if (info.measured_lufs === null) return "The mix is silent.";
  const top = info.measured_true_peak_db === null ? "" : `, loudest moment ${num(info.measured_true_peak_db, 1, true)} dB`;
  const measured = `Now ${num(info.measured_lufs)} LUFS${top}.`;
  if (mode === "off" || info.lufs === null) return measured;
  const peak = info.true_peak_db === null ? "" : `, loudest moment ${num(info.true_peak_db, 1, true)} dB`;
  return `${measured} Your export: ${num(info.lufs)} LUFS${peak}.`;
}

/** The written files as short rows: what it is, and the path Show in Finder opens. */
export interface SavedFile {
  key: string;
  label: string;
  /** the file's name, for the title */
  name: string;
  path: string;
}

const FILE_LABELS: [keyof ExportFiles, string][] = [
  ["tracklist", "Tracklist"],
  ["srt", "Captions .srt"],
  ["vtt", "Captions .vtt"],
  ["markers", "Markers .csv"],
  ["poster", "Poster"],
];

export function savedFiles(files: ExportFiles | undefined, posters: string[] | undefined = files?.posters): SavedFile[] {
  const out: SavedFile[] = [];
  for (const [key, label] of FILE_LABELS) {
    const path = files?.[key];
    if (typeof path === "string") out.push({ key, label, name: fileName(path), path });
  }
  const colour = files?.colour ?? [];
  if (colour.length) out.push({ key: "colour", label: colour.length === 1 ? "Colour file" : `${colour.length} colour files`, name: fileName(colour[0]), path: colour[0] });
  if (posters && posters.length)
    out.push({ key: "posters", label: posters.length === 1 ? "1 poster" : `${posters.length} posters`, name: fileName(posters[0]), path: posters[0] });
  return out;
}

const PEAK = /together can peak at about ([+\-−]?[\d.]+) dB\. Lower the mix by ([\d.]+) dB/;
const CROWD_UNREAD = /^(.+?)'s sound could not be read, so the crowd was left out\.?$/;
const LEVEL_UNREAD = /^(.+?)'s sound could not be read, so its level was not matched\.?$/;
const STILLS = /^(?:A held frame's picture|(\d+) held frames' pictures) couldn't be saved/;
const QUIET = /^(.+) was recorded very quietly/;
const LANDS = /^The mix lands at (-?[\d.]+) LUFS, not (-?[\d.]+)/;

/** How many dB a clipping warning asks the mix to come down (whole dB, rounded up), or null for any other warning. */
export function peakLowerDb(w: string): number | null {
  const m = PEAK.exec(w);
  return m ? Math.max(1, Math.ceil(Number(m[2]) - 1e-9)) : null;
}

/** The Loudness target that lowers a mix measured at `lufs` by at least `db` (whole LUFS, in the engine's range). */
export function loweredTarget(lufs: number, db: number): number {
  return Math.min(-6, Math.max(-30, Math.floor(lufs - db + 1e-9)));
}

/** An export warning in one short line ("The music and crowd are too loud together"); anything else as it is. */
export function warningLine(w: string): string {
  let m = PEAK.exec(w);
  if (m) return "The music and crowd are too loud together";
  m = CROWD_UNREAD.exec(w);
  if (m) return `Can't read ${m[1]}'s sound: no crowd`;
  m = LEVEL_UNREAD.exec(w);
  if (m) return `Can't read ${m[1]}'s sound: level not matched`;
  m = STILLS.exec(w);
  if (m) return m[1] ? `${m[1]} held frames are empty` : "A held frame is empty";
  m = LANDS.exec(w);
  if (m) return "A little quieter than you asked: louder would distort";
  m = QUIET.exec(w);
  if (m) return `${m[1]} is very quiet: turn it up in your editor`;
  return w;
}

/** A recording's import warning about its sound in one short line ("Sound clips in 2.3%"); anything else as it is. */
export function audioWarningLine(w: string): string {
  let m = /^Its sound clips in ([\d.]+)%/.exec(w);
  if (m) return `Sound clips in ${m[1]}%`;
  m = /^Its sound is silent for (\d+)%/.exec(w);
  if (m) return `Silent for ${m[1]}%`;
  if (/^Its sound is silent/.test(w)) return "Silent: mic off?";
  return w;
}
