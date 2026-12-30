/** Changing what a saved video is made as (its Recipe), and saying it. The numbers themselves are the engine's (export/recipe.py). */
import type { MadeVideo, ProresKind, Recipe, VideoCodec, VideoPreset, VideoShape, VideoSize, VideoSound, VideoView } from "../api/types";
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
  if (r.codec === "prores") return { ...next, container: "mp4", sound: raw(r.sound) ? "aac" : r.sound, hdr: r.hdr && codec === "hevc" };
  return codec === "hevc" ? { ...next, max_mbps: null } : { ...next, hdr: false };
}

export function setSize(r: Recipe, size: VideoSize, made: Pick<MadeVideo, "w" | "h">): Recipe {
  const own = size === "custom";
  return { ...r, size, width: own ? (r.width ?? made.w) : null, height: own ? (r.height ?? made.h) : null, level: "auto" };
}

export function setSound(r: Recipe, sound: VideoSound): Recipe {
  const back = raw(r.sound) && r.codec !== "prores"; // the MOV came with the uncompressed sound
  return { ...r, sound, container: raw(sound) ? "mov" : back ? "mp4" : r.container };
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

/** As a field shows it, to two decimals: "1.25" */
export const fieldNumber = (n: number) => String(Number(n.toFixed(2)));

/** "3840 × 2160 · 29.97 · H.264 · 45 Mbps · MP4" */
export function madeOf(m: MadeVideo): string {
  const hdr = m.hdr ? ["HDR"] : [];
  const how = m.codec === "prores" ? [`ProRes ${PRORES_FULL[m.prores]}`] : [CODEC_WORD[m.codec], `${plainNumber(m.mbps)} Mbps`];
  return [`${m.w} × ${m.h}`, m.fps, ...how, ...hdr, m.container.toUpperCase()].join(" · ");
}

export const comesTo = (v: Pick<VideoView, "bytes" | "render_s">) => `About ${fileSize(v.bytes)}, ${saveTime(v.render_s)} to save`;

/** What "Save as" says. */
export const videoWord = (r: Pick<Recipe, "codec" | "container">) => (r.codec === "prores" ? "ProRes" : r.container.toUpperCase());

/**
 * A preset's recipe as it would be used now. One of your own remembers its watermark and its shape; a built-in one has
 * no say in the watermark, and keeps the shape there is unless it isn't made for it (Shorts is upright).
 */
export function asPicked(p: VideoPreset, now: Recipe | null): Recipe {
  if (p.mine || !now) return p.recipe;
  const shape = p.shapes.includes(now.shape) ? now.shape : (p.shapes[0] ?? now.shape);
  return { ...p.recipe, watermark: now.watermark, shape, fit: shape === now.shape && now.fit };
}

/** The recipe in another shape. The settings that go with the old one go with it, to the first preset made for the new. */
export function withShape(r: Recipe, shape: VideoShape, view: VideoView): Recipe {
  if (r.shape === shape) return r;
  const next = { ...r, shape, fit: r.fit && (view.for === "clip" || shape !== "own") };
  const from = view.presets.find((p) => p.id === r.preset);
  if (from?.mine || from?.shapes.includes(shape)) return next;
  const fits = view.presets.filter((p) => !p.mine && p.shapes.includes(shape));
  const to = fits.find((p) => p.shapes.length < view.shapes.length) ?? fits[0]; // a platform's before a master for any shape
  return to ? asPicked(to, next) : next;
}

/** An upright platform's (Shorts, Reels, TikTok): not made for the shape the set was filmed in, nor for every shape. */
const upright = (p: VideoPreset) => !p.mine && p.shapes[0] === "9:16";

/**
 * The presets the panel shows: the ones for the shape in use. A set in the shape it was filmed in shows the upright
 * platforms' too, so Shorts, Reels and TikTok are one press away; picking one turns the video to 9:16.
 */
export const panelPresets = (view: VideoView, r: Recipe | null): VideoPreset[] =>
  view.presets.filter((p) => p.mine || !r || p.shapes.includes(r.shape) || (view.for === "set" && r.shape === "own" && upright(p)));

/** What the video is set to, in a few words: "YouTube 4K", "TikTok · 9:16", "Vimeo, changed". */
export function videoValue(view: VideoView, r: Recipe | null, changed = false): string {
  const p = view.presets.find((x) => x.id === r?.preset);
  if (!r || !p) return madeOf(view.made).split(" · ")[0];
  const shape = view.for === "set" && r.shape !== "own" ? view.shapes.find((s) => s.id === r.shape)?.label : null;
  return `${p.name}${changed ? ", changed" : ""}${shape ? ` · ${shape}` : ""}`;
}

/** As kept in a preset, for any project: a shape by its name, for "own" is another one in the clips than in the set. */
export function toKeep(r: Recipe, view: VideoView): Recipe {
  const own = view.shapes.find((s) => s.id === "own")?.label;
  return r.shape === "own" && (own === "9:16" || own === "4:5" || own === "1:1") ? { ...r, shape: own } : r;
}
