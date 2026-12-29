import type { Camera, ExportSettings, ExportView, Job, MediaInfo, Project, Recording, SyncResult } from "../api/types";

export const media = (path: string): MediaInfo => ({
  path, duration_s: 100, width: 3840, height: 2160, fps: { num: 30000, den: 1001 }, video_codec: "hevc",
  bit_depth: 8, aspect_label: "16:9", color_profile: "standard", color_confidence: 0.9, has_audio: true,
  audio_sample_rate: 48000, creation_time: null, camera_model: null, is_gopro: true, variable_fps: false,
});

export const rec = (id: string, over: Partial<Recording> = {}): Recording => ({
  id, files: [`/Volumes/T7/Sets/012/${id}.MP4`], media: [media(`/Volumes/T7/Sets/012/${id}.MP4`)],
  duration_s: 100, offline: false, proxy_path: `/p/${id}.mp4`, warnings: [], color_override: null, ...over,
});

export const cam = (label: string, recordings: Recording[], id = label.toLowerCase().replace(/\W/g, "")): Camera => ({
  id, label, role: "wide", motion: "fixed", recordings,
});

export const sync = (status: SyncResult["status"], confidence = 0.9): SyncResult => ({
  offset_s: 0, drift_ppm: 0, confidence, status, windows: [], nudge_s: 0, reasons: [], decision_rev: 0, accepted_overlaps: [],
});

export const project = (over: Partial<Project> = {}): Project => ({
  schema_version: 1, id: "p1", name: "#012 Warehouse", created_at: "2026-11-10T12:00:00",
  master_audio: media("/Volumes/T7/Sets/012/master.wav"), master_offline: false,
  cameras: [], sync: {}, settings: { width: 3840, height: 2160, fps: { num: 30000, den: 1001 } }, ...over,
});

export const job = (id: string, over: Partial<Job> = {}): Job => ({
  id, kind: "proxy", project_id: "p1", target: null, status: "running", progress: 0, message: "", error: null, ...over,
});

/** Marks the Cuts, Motion, Export and Clips tours seen (each holds the keys while open; they have their own tests in TimelineScreen.test). */
export function seeStepTours() {
  try {
    for (const id of ["cuts", "motion", "colour", "export", "clips"]) localStorage.setItem(`boothsync:tour:${id}`, "1");
  } catch {
    /* storage unavailable */
  }
}

/** What the engine sends in every export view, at its defaults: a test's own view goes over it. */
export const EXPORT_SETTINGS: ExportSettings = {
  lead_s: 15, tail_s: 15, room_camera_id: null, crowd_level: "off", crowd_custom_db: -15, picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2,
  crowd_remove_pa: true, crowd_pa_method: "subtract", crowd_ride: true, loudness: "off", loudness_custom_lufs: -14, song_sequences: false, multicam_sequence: false, posters: true, graded_clips: false,
  folder: null, file_name: null, poster_t: null, description_note: null, fps: "source", mp3_quality: "high", artist: null, video: null,
};
export const EXPORT_VIEW = {
  last_video: null, video_done: false, last_editor: null, editor_done: false, description: null, artist: "",
  saves: { folder: "/Users/dj/Movies/SET 012/exports", source: "project", missing: false, name: "SET 012", default_name: "SET 012" },
  rate: { source: "29.97", value: "29.97", cameras: ["29.97"], mixed: false, uneven: false, choices: [{ id: "24", rate: "23.976", ok: true }, { id: "30", rate: "29.97", ok: true }] },
} satisfies Partial<ExportView>;
