import type { Camera, ColorProfile, Fps, MediaInfo, Project, Recording } from "../api/types";

export interface Warning {
  level: "info" | "warn" | "error";
  text: string;
  /** Set by warningsFor so the caller can place the warning under its own recording. */
  recId?: string;
  /** What the row offers next to the warning: say whether it is log, or find the file again. */
  action?: "confirm-color" | "locate";
  /** shown on the camera's row too: footage is missing */
  urgent?: true;
}

/** Some files give 0/0 or 30/0 for a rate they don't know. */
export const fpsKnown = (fps: Fps | null | undefined): fps is Fps => !!fps && fps.num > 0 && fps.den > 0;

/** 29.97, 59.94, 23.976, 24: up to 3 decimals, no trailing zeros; "Not known" for a rate that is none. */
export function fpsLabel(fps: Fps): string {
  if (!fpsKnown(fps)) return "Not known";
  return String(Number((fps.num / fps.den).toFixed(3)));
}

const sameFps = (a: Fps, b: Fps) => Math.abs(a.num / a.den - b.num / b.den) < 0.01;

/** The colour profile in force: the user's confirmation, else the detected one. */
export const effectiveColor = (rec: Recording, m: MediaInfo): ColorProfile => rec.color_override ?? m.color_profile;

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p: string) => (p.lastIndexOf("/") > 0 ? p.slice(0, p.lastIndexOf("/")) : p);

/** "8K", "5.3K", "4K", "1080p": a picture's size the way people say it. */
export function resLabel(m: Pick<MediaInfo, "width" | "height" | "sphere">): string {
  const w = m.sphere?.[0] ?? Math.max(m.width, m.height); // a 360 camera: all it filmed
  return w >= 7600 ? "8K" : w >= 4500 ? `${(Math.floor(w / 100) / 10).toFixed(1)}K` : w >= 3800 ? "4K" : w >= 2600 ? "2.7K" : `${Math.min(m.width, m.height)}p`;
}

/** "33:07", or "1:02:05" past an hour. */
export function lengthLabel(seconds: number): string {
  const t = Math.max(0, Math.round(seconds));
  const h = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** A camera's one line of facts: "5.3K, 33:07". Its recordings added up; the size is the first one's. */
export function specShort(recs: Recording[]): string {
  const m = recs.find((r) => r.media[0])?.media[0];
  const total = lengthLabel(recs.reduce((sum, r) => sum + r.duration_s, 0));
  return m ? `${resLabel(m)}, ${total}` : total;
}

const NOT_LOG: ColorProfile[] = ["standard", "graded", "hdr_hlg", "hdr_pq", "sdr_2020", "sdr_p3", "unknown"];
/** The log curves' names, as the engine's (media/log_curves.py). */
const LOG_NAME: Partial<Record<ColorProfile, string>> = {
  gp_log: "GP-Log",
  gp_log2: "GP-Log2",
  slog3: "S-Log3",
  slog2: "S-Log2",
  apple_log: "Apple Log",
  vlog: "V-Log",
  clog3: "C-Log3",
  clog2: "C-Log2",
  dlog: "D-Log",
  dlog2: "D-Log 2",
  dlog_m: "D-Log M",
  slog3_sg3: "S-Log3, S-Gamut3",
  clog: "C-Log",
  nlog: "N-Log",
  flog: "F-Log",
  flog2: "F-Log2",
  flog2c: "F-Log2 C",
  apple_log2: "Apple Log 2",
  samsung_log: "Samsung Log",
  ilog: "I-Log",
  bmd5: "Film Gen 5",
  llog: "L-Log",
  omlog: "OM-Log",
  logc3: "LogC3",
  logc4: "LogC4",
  log3g10: "Log3G10",
};

/** Import's Details: was it shot in log, and which one. The file's own word first, then what BoothSync worked out. */
export function colourText(rec: Recording, m: MediaInfo): string {
  if (rec.color_override === null && m.log_profile) return m.log_profile === "Log" ? "Log" : `Log (${m.log_profile})`;
  const p = effectiveColor(rec, m);
  if (p === "hdr_hlg") return "HDR (HLG)";
  if (p === "hdr_pq") return "HDR (PQ)";
  if (p === "sdr_2020" || p === "sdr_p3") return "Wide color";
  if (p === "unknown") return "Not known";
  if (p === "standard") return "Standard";
  if (p === "graded") return "Already graded";
  const name = LOG_NAME[p];
  return `${rec.color_override !== null || m.color_confidence >= 1 ? "Log" : "Probably log"}${name ? ` (${name})` : ""}`;
}

/** Import's Details: what the camera's own microphone recorded. */
export function soundText(m: MediaInfo): string {
  if (!m.has_audio) return "None";
  const n = m.audio_channels;
  return n == null ? "Yes" : n === 1 ? "Mono" : n === 2 ? "Stereo" : `${n} channels`;
}

/** The engine's words for files an import left out, and for one whose picture stops early (api/services.py). */
const MISSING = /^Not added: | is cut short: /;

const ORDER = { error: 0, warn: 1, info: 2 } as const;

/** Warnings for one recording: errors, then warnings, then info. */
export function recordingWarnings(rec: Recording, project: Project): Warning[] {
  const out: Warning[] = [];
  const m = rec.media[0];
  const pf = project.settings.fps;
  if (rec.offline) {
    const gone = rec.missing?.length ? rec.missing : rec.files;
    const more = gone.length > 1 ? ` and ${gone.length - 1} more were` : " was";
    out.push({
      level: "error",
      text: rec.missing?.length && !rec.drive_away ? `${baseName(gone[0])}${more} moved or deleted.` : `Offline. Connect the drive with ${dirName(gone[0] ?? "")}.`,
      action: "locate",
    });
  }
  // a sound file has no picture to warn about
  if (m && (m.width > 0 || m.height > 0)) {
    if (fpsKnown(m.fps) && fpsKnown(pf) && !sameFps(m.fps, pf)) out.push({ level: "warn", text: `Filmed at ${fpsLabel(m.fps)} frames a second. It will be matched to the project's ${fpsLabel(pf)}.` });
    if (m.variable_fps) out.push({ level: "warn", text: "The frame rate changes in this file. It will be evened out." });
    if (!NOT_LOG.includes(m.color_profile) && rec.color_override === null && !m.color_ask && m.color_confidence < 0.8) // the camera asks (CameraColour)
      out.push({ level: "warn", text: "Looks flat and gray, like log footage. Is it?", action: "confirm-color" });
    if (m.width < project.settings.width)
      out.push({ level: "warn", text: `${m.width}×${m.height} is below the project's ${project.settings.width}×${project.settings.height}. It will be scaled up.` });
    if (m.aspect_label === "8:7" || m.aspect_label === "4:3") out.push({ level: "info", text: "Cropped to 16:9 in the full set." });
    if (!m.has_audio) out.push({ level: "error", text: "No sound. Line it up by hand." });
    if (rec.media.some((c) => c.width !== m.width || c.height !== m.height || (c.fps && m.fps && !sameFps(c.fps, m.fps))))
      out.push({ level: "warn", text: "Chapters differ in resolution or frame rate. Showing the first chapter." });
  }
  for (const w of rec.warnings) out.push({ level: "warn", text: w, ...(MISSING.test(w) && { urgent: true as const }) });
  return out.map((w) => ({ ...w, recId: rec.id })).sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}

/** Every warning for a camera's recordings, each tagged with its recording id. */
export function warningsFor(camera: Camera, project: Project): Warning[] {
  return camera.recordings.flatMap((r) => recordingWarnings(r, project));
}

/** A warning the DJ must act on shows on the camera's row; the rest wait in its Details. */
export const isUrgent = (w: Warning): boolean => w.level === "error" || w.urgent === true || w.action === "confirm-color";
