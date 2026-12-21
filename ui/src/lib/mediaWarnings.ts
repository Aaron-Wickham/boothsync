import type { Camera, ColorProfile, Fps, MediaInfo, Project, Recording } from "../api/types";
import { formatOffset } from "./timecode";

export interface Warning {
  level: "info" | "warn" | "error";
  text: string;
  /** Set by warningsFor so the caller can place the warning under its own recording. */
  recId?: string;
  /** What the row offers next to the warning: refetch the health check, confirm the colour profile, or change the one the user set. */
  action?: "check-lut" | "confirm-color" | "change-color";
}

/** Whether the GP-Log LUT exists. `undefined` (health not loaded) means unknown: no LUT warning. */
export interface WarningEnv {
  gplogLut: boolean;
}

export const LUT_PATH = "~/.boothsync/luts/gplog_to_rec709.cube";

/** 29.97, 59.94, 23.976, 24: up to 3 decimals, no trailing zeros. */
export function fpsLabel(fps: Fps): string {
  return String(Number((fps.num / fps.den).toFixed(3)));
}

const sameFps = (a: Fps, b: Fps) => Math.abs(a.num / a.den - b.num / b.den) < 0.01;

/** The colour profile in force: the user's confirmation, else the detected one. */
export const effectiveColor = (rec: Recording, m: MediaInfo): ColorProfile => rec.color_override ?? m.color_profile;

export function colorLabel(rec: Recording, m: MediaInfo): string {
  const p = effectiveColor(rec, m);
  if (p === "hdr_hlg") return "HDR HLG";
  if (p === "hdr_pq") return "HDR PQ";
  if (p === "unknown") return "Unknown colour";
  if (p === "gp_log") {
    const conf = rec.color_override ? 1 : m.color_confidence;
    return conf < 1 ? `GP-Log ${Math.round(conf * 100)}%` : "GP-Log";
  }
  return "Standard";
}

export const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
export const dirName = (p: string) => (p.lastIndexOf("/") > 0 ? p.slice(0, p.lastIndexOf("/")) : p);

/** `{w}×{h} · {aspect} · {fps} fps · {bit}-bit · {color} · {H:MM:SS.mmm} · {n} chapter(s)`; values come from the first chapter. */
export function specLine(rec: Recording): string {
  const m = rec.media[0];
  if (!m) return "No media details yet";
  const parts = [`${m.width}×${m.height}`, m.aspect_label];
  if (m.fps) parts.push(`${fpsLabel(m.fps)} fps${m.variable_fps ? " (variable)" : ""}`);
  if (m.bit_depth != null) parts.push(`${m.bit_depth}-bit`);
  parts.push(colorLabel(rec, m), formatOffset(rec.duration_s), `${rec.media.length} ${rec.media.length === 1 ? "chapter" : "chapters"}`);
  return parts.join(" · ");
}

/** "5.3K · 29.97 · 33:07" (plus "GP-Log" or HDR when it isn't normal colour): the card's one line; specLine is its tooltip. */
export function specShort(rec: Recording): string {
  const m = rec.media[0];
  if (!m) return "No media details yet";
  const w = Math.max(m.width, m.height);
  const h = Math.min(m.width, m.height);
  const res = w >= 4500 ? `${(w / 1000).toFixed(1)}K` : w >= 3800 ? "4K" : w >= 2600 ? "2.7K" : `${h}p`;
  const parts = [res];
  if (m.fps) parts.push(`${fpsLabel(m.fps)}${m.variable_fps ? " (variable)" : ""}`);
  const colour = colorLabel(rec, m);
  if (!/^(standard|normal colour)$/i.test(colour)) parts.push(colour);
  const t = Math.max(0, Math.round(rec.duration_s));
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = String(t % 60).padStart(2, "0");
  parts.push(hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`);
  return parts.join(" · ");
}

/** The colour the user chose, in plain words. */
const OVERRIDE_LABEL: Record<ColorProfile, string> = {
  gp_log: "GP-Log",
  standard: "Normal colour",
  hdr_hlg: "HDR HLG",
  hdr_pq: "HDR PQ",
  unknown: "Unknown colour",
};

const ORDER = { error: 0, warn: 1, info: 2 } as const;

/** Warnings for one recording: errors, then warnings, then info. */
export function recordingWarnings(rec: Recording, project: Project, env?: WarningEnv): Warning[] {
  const out: Warning[] = [];
  const m = rec.media[0];
  const pf = project.settings.fps;
  if (rec.offline) out.push({ level: "error", text: `Offline. Connect the drive with ${dirName(rec.files[0] ?? "")}.` });
  if (m) {
    if (m.fps && pf && !sameFps(m.fps, pf)) out.push({ level: "warn", text: `${fpsLabel(m.fps)} fps; project is ${fpsLabel(pf)} fps. Will be conformed.` });
    if (m.variable_fps) out.push({ level: "warn", text: `Variable frame rate. Will be conformed to ${pf ? `${fpsLabel(pf)} fps` : "the project frame rate"}.` });
    if (m.color_profile === "gp_log" && rec.color_override === null && m.color_confidence < 0.8)
      out.push({ level: "warn", text: "Looks like GP-Log, the flat, grey-looking GoPro picture. Is it?", action: "confirm-color" });
    if (effectiveColor(rec, m) === "gp_log" && env && !env.gplogLut)
      out.push({ level: "error", text: `GP-Log LUT missing. Put it at ${LUT_PATH}`, action: "check-lut" });
    if (m.width < project.settings.width)
      out.push({ level: "warn", text: `${m.width}×${m.height} is below the project's ${project.settings.width}×${project.settings.height}. Will be upscaled.` });
    if (m.aspect_label === "8:7" || m.aspect_label === "4:3") out.push({ level: "info", text: "Centre-cropped to 16:9 for the long-form." });
    if (!m.has_audio) out.push({ level: "error", text: "No audio. Sync must be set by hand." });
    if (rec.media.some((c) => c.width !== m.width || c.height !== m.height || (c.fps && m.fps && !sameFps(c.fps, m.fps))))
      out.push({ level: "warn", text: "Chapters differ in resolution or frame rate. Showing the first chapter." });
  }
  if (rec.color_override) out.push({ level: "info", text: `Colour: ${OVERRIDE_LABEL[rec.color_override]}, set by you.`, action: "change-color" });
  for (const w of rec.warnings) out.push({ level: "warn", text: w });
  return out.map((w) => ({ ...w, recId: rec.id })).sort((a, b) => ORDER[a.level] - ORDER[b.level]);
}

/** Every warning for a camera's recordings, each tagged with its recording id. */
export function warningsFor(camera: Camera, project: Project, env?: WarningEnv): Warning[] {
  return camera.recordings.flatMap((r) => recordingWarnings(r, project, env));
}
