/** The engine's answer about a set's video, as its own tests have it: YouTube 4K over 44:55. */
import type { MadeVideo, Recipe, VideoPreset, VideoShape, VideoView } from "../api/types";

export const RECIPE: Recipe = {
  preset: "youtube-4k", shape: "own", fit: false, codec: "h264", prores: "hq", container: "mp4", size: "2160", width: null, height: null, fps: "source", mbps: null, max_mbps: null,
  fit_gb: null, old_times: null, profile: "high", level: "auto", keyframe_s: 0.5, b_frames: true, hdr: false, sound: "aac", aac_kbps: 320, hz: 48000, mono: false, watermark: null,
};
export const MADE: MadeVideo = {
  w: 3840, h: 2160, codec: "h264", prores: "hq", mbps: 45, max_mbps: 68, profile: "high", level: "auto", keyframe_s: 0.5, b_frames: true, hdr: false, sound: "aac",
  aac_kbps: 320, hz: 48000, mono: false, container: "mp4", suffix: ".mp4", fps: "29.97",
};
const preset = (id: string, name: string, what: string, recipe: Partial<Recipe>, mine = false, shapes: VideoShape[] = ["own"]): VideoPreset => ({ id, name, what, mine, shapes, recipe: { ...RECIPE, ...recipe, preset: id } });
export const SET_PRESETS = [
  preset("youtube-4k", "YouTube 4K", "4K · H.264", {}),
  preset("youtube-1080p", "YouTube 1080p", "1080p · H.264", { size: "1080" }),
  preset("prores-master", "ProRes master", "Full size · 422 HQ", { size: "project", codec: "prores", container: "mov", sound: "pcm24" }, false, ["own", "9:16", "4:5", "1:1"]),
  preset("tiktok", "TikTok", "1080p · H.264", { size: "1080" }, false, ["9:16", "4:5", "1:1"]),
];
export const OWN = preset("mine-1", "Warehouse", "1440p · HEVC", { size: "1440", codec: "hevc" }, true);
const sizes = [["4320", "8K", 7680, 4320], ["2160", "4K", 3840, 2160], ["1440", "1440p", 2560, 1440], ["1080", "1080p", 1920, 1080], ["720", "720p", 1280, 720], ["480", "480p", 854, 480]] as const;

export function videoView(recipe: Partial<Recipe> = {}, over: Partial<VideoView> = {}): VideoView {
  const r = { ...RECIPE, ...recipe };
  const presets = over.presets ?? SET_PRESETS;
  const p = presets.find((x) => x.id === r.preset);
  const size = sizes.find(([id]) => id === r.size);
  const [w, h] = [r.width ?? size?.[2] ?? 1920, r.height ?? size?.[3] ?? 1080];
  return {
    for: "set", recipe: r, preset: p ? { id: p.id, name: p.name, mine: p.mine } : null, changed: !!p && JSON.stringify({ ...p.recipe, watermark: r.watermark, shape: r.shape, fit: r.fit }) !== JSON.stringify(r),
    made: { ...MADE, w, h, codec: r.codec, prores: r.prores, container: r.container, sound: r.sound, hdr: r.hdr },
    seconds: 2695, bytes: 15.2e9, render_s: 1500,
    options: {
      size: sizes.map(([id, label, w, h]) => ({ id, label, w, h, off: id === "4320" && r.codec === "h264" ? "8K needs HEVC or ProRes on this Mac" : null })),
      fps: [["source", "Same"], ...["23.976", "24", "25", "29.97", "30", "48", "50", "59.94", "60"].map((x) => [x, x])].map(([id, label]) => ({ id, label, off: Number(id) > 30 ? "No camera films this fast" : null })),
      level: ["auto", "3.0", "3.1", "3.2", "4.0", "4.1", "4.2", "5.0", "5.1", "5.2"].map((id) => ({ id, label: id === "auto" ? "Auto" : id, off: Number(id) < 5.1 ? "Too low for this video" : null })),
    },
    shapes: [{ id: "own", label: "16:9" }, { id: "9:16", label: "9:16" }, { id: "4:5", label: "4:5" }, { id: "1:1", label: "1:1" }],
    crops: r.shape !== "own" && !r.fit, framed: null,
    shape: (w / h).toFixed(2), watermark: null, last_watermark: null, no_hdr: r.codec === "h264" ? "HDR needs HEVC or ProRes" : null, off: null, notes: [], warnings: [], presets, ...over,
  };
}
