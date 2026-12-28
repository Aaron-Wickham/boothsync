/** Changing what a saved video is made as (its Recipe), and saying it. The numbers themselves are the engine's (export/recipe.py). */
import type { MadeVideo, ProresKind, Recipe, VideoCodec, VideoSize, VideoSound, VideoView } from "../api/types";
import { fileSize, saveTime } from "./exportVideo";

export const CODEC_WORD: Record<VideoCodec, string> = { h264: "H.264", hevc: "HEVC", prores: "ProRes" };
export const PRORES_WORD: Record<ProresKind, string> = { proxy: "Proxy", lt: "LT", "422": "422", hq: "HQ", "4444": "4444", xq: "XQ" };
const PRORES_FULL: Record<ProresKind, string> = { proxy: "422 Proxy", lt: "422 LT", "422": "422", hq: "422 HQ", "4444": "4444", xq: "4444 XQ" };

/** How the quality was said: left to the app, as before recipes, a bitrate, or the file's size. */
export type Quality = "auto" | "before" | "rate" | "size";

const NO_RATE = { mbps: null, max_mbps: null, fit_gb: null, old_times: null } as const;
const raw = (s: VideoSound) => s === "pcm16" || s === "pcm24";

/** An MP4 can't hold ProRes, and few players read uncompressed sound in one. */
export const needsMov = (r: Pick<Recipe, "codec" | "sound">) => r.codec === "prores" || raw(r.sound);

export function setCodec(r: Recipe, codec: VideoCodec): Recipe {
  if (codec === r.codec) return r;
  const next: Recipe = { ...r, codec, level: "auto" };
  if (codec === "prores") return { ...next, ...NO_RATE, container: "mov", sound: r.sound === "aac" ? "pcm24" : r.sound };
  if (r.codec === "prores") return { ...next, container: "mp4", sound: raw(r.sound) ? "aac" : r.sound };
  return codec === "hevc" ? { ...next, max_mbps: null } : next;
}

export function setSize(r: Recipe, size: VideoSize, made: Pick<MadeVideo, "w" | "h">): Recipe {
  const own = size === "custom";
  return { ...r, size, width: own ? (r.width ?? made.w) : null, height: own ? (r.height ?? made.h) : null, level: "auto" };
}

export function setSound(r: Recipe, sound: VideoSound): Recipe {
  return { ...r, sound, container: raw(sound) ? "mov" : r.container };
}

export function qualityOf(r: Recipe): Quality {
  return r.fit_gb !== null ? "size" : r.mbps !== null ? "rate" : r.old_times !== null ? "before" : "auto";
}

/** `bytes`: what one file comes to now, where a file size starts. */
export function setQuality(r: Recipe, q: Quality, made: Pick<MadeVideo, "mbps" | "max_mbps" | "codec">, bytes: number): Recipe {
  if (q === "before") return r;
  const none = { ...r, ...NO_RATE };
  if (q === "rate") return { ...none, mbps: made.mbps, max_mbps: made.codec === "h264" ? made.max_mbps : null };
  if (q === "size") {
    const gb = bytes / 1e9;
    return { ...none, fit_gb: Math.max(0.01, Number(gb.toFixed(gb < 1 ? 2 : 1))) };
  }
  return none;
}

/** "45", "7.5" */
export const plainNumber = (n: number) => String(Number(n.toFixed(n < 1 ? 2 : 1)));

/** "3840 × 2160 · 29.97 · H.264 · 45 Mbps · MP4" */
export function madeOf(m: MadeVideo): string {
  const how = m.codec === "prores" ? [`ProRes ${PRORES_FULL[m.prores]}`] : [CODEC_WORD[m.codec], `${plainNumber(m.mbps)} Mbps`];
  return [`${m.w} × ${m.h}`, m.fps, ...how, m.container.toUpperCase()].join(" · ");
}

export const comesTo = (v: Pick<VideoView, "bytes" | "render_s">) => `About ${fileSize(v.bytes)}, ${saveTime(v.render_s)} to save`;

/** What "Save as" says. */
export const videoWord = (r: Pick<Recipe, "codec" | "container">) => (r.codec === "prores" ? "ProRes" : r.container.toUpperCase());
