import type { Camera, Job, MediaInfo, Project, Recording, SyncResult } from "../api/types";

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
