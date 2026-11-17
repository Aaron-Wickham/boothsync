// Mirrors engine/src/setcut/project/models.py and engine/src/setcut/jobs/queue.py.
// Field names stay snake_case. Datetimes arrive as ISO-8601 strings.

export interface Fps {
  num: number;
  den: number;
}

export type ColorProfile = "standard" | "hdr_hlg" | "hdr_pq" | "gp_log" | "unknown";

export interface MediaInfo {
  path: string;
  duration_s: number;
  width: number;
  height: number;
  fps: Fps | null;
  video_codec: string | null;
  bit_depth: number | null;
  aspect_label: string;
  color_profile: ColorProfile;
  color_confidence: number;
  has_audio: boolean;
  audio_sample_rate: number | null;
  creation_time: string | null;
  camera_model: string | null;
  is_gopro: boolean;
  variable_fps: boolean;
}

export interface Recording {
  id: string;
  files: string[];
  media: MediaInfo[];
  duration_s: number;
  offline: boolean;
  proxy_path: string | null;
  warnings: string[];
  /** User-confirmed colour profile; null when the detected one stands. */
  color_override: ColorProfile | null;
}

export type Role = "wide" | "decks" | "dj_face" | "crowd" | "other";
export type Motion = "fixed" | "mobile";

export interface Camera {
  id: string;
  label: string;
  role: Role;
  motion: Motion;
  recordings: Recording[];
}

export interface SyncWindow {
  rec_t: number;
  offset_s: number;
  score: number;
  inlier: boolean;
}

export type SyncStatus = "pending" | "ok" | "needs_review" | "manual_required" | "manual";

export type ReasonCode =
  | "few_check_points"
  | "low_agreement"
  | "ambiguous_match"
  | "overlaps_recording"
  | "clock_disagrees"
  | "no_audio"
  | "placed_by_clock"
  | "clock_estimate_only";

/** Why a result needs a look ("warn") or how it was placed ("info"). Show `short` and `detail` as sent. */
export interface SyncReason {
  code: ReasonCode;
  /** <= 6 words, shown on the row */
  short: string;
  /** one sentence with the numbers */
  detail: string;
  level: "info" | "warn";
  /** The other recording an overlap is about; show it with its camera. */
  ref_recording_id?: string | null;
}

export interface SyncResult {
  offset_s: number;
  drift_ppm: number;
  confidence: number;
  status: SyncStatus;
  windows: SyncWindow[];
  nudge_s: number;
  /** The master this result was computed against; results against another master arrive as "pending". */
  master_path?: string | null;
  master_mtime_ns?: number | null;
  reasons: SyncReason[];
  /** Bumped by every user decision (nudge, manual offset, accept). */
  decision_rev: number;
  /** Overlap details the user accepted. */
  accepted_overlaps: string[];
}

export interface SyncSummary {
  /** status ok or manual */
  ok: number;
  review: number;
  manual_required: number;
  /** no result yet, or status pending */
  pending: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  folder: string;
  created_at: string;
  camera_count: number;
  offline: boolean;
  /** null when the project folder is offline and could not be read. */
  sync_summary: SyncSummary | null;
}

export interface ProjectSettings {
  width: number;
  height: number;
  /** null only before the engine derives a default; served projects always have it. */
  fps: Fps | null;
}

export interface Project {
  schema_version: 1;
  id: string;
  name: string;
  created_at: string;
  master_audio: MediaInfo | null;
  master_offline: boolean;
  cameras: Camera[];
  /** keyed by recording id */
  sync: Record<string, SyncResult>;
  settings: ProjectSettings;
}

export type JobKind = "probe" | "proxy" | "sync" | "import" | "place" | "analyze";
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface Job {
  id: string;
  kind: JobKind;
  project_id: string;
  target: string | null;
  status: JobStatus;
  progress: number;
  message: string;
  error: string | null;
}

export type PickKind = "files" | "folder" | "audio";

export interface PickResult {
  /** Empty when the user cancelled the picker. */
  paths: string[];
}

export interface Health {
  ok: boolean;
  ffmpeg: string;
  ffprobe: string;
  gplog_lut: boolean;
  default_project_dir: string;
  analysis: { ready: boolean; device: "mps" | "cpu"; detail: string };
}

export interface WaveformResult {
  /** 2 * points floats: min0, max0, min1, max1, ... */
  peaks: number[];
}

export interface EnvelopeResult {
  /** `points` onset-envelope values, each 0..1 */
  values: number[];
  /** The window's raw kick-band onset peak before scaling (0 = silence). Weak bass reads low here: not an audio check. */
  peak_abs: number;
  /** The window's full-band sample peak, max |sample| (0 = silence): the "is there camera audio" check. */
  full_peak_abs: number;
}

export interface ProjectSettingsPatch {
  width?: number;
  height?: number;
  fps?: Fps;
}

export interface CameraPatch {
  label?: string;
  role?: Role;
  motion?: Motion;
}

/** Events pushed over /ws. */
export type EngineEvent =
  | { type: "job"; job: Job }
  | { type: "project_changed"; project_id: string }
  /** Synthetic, emitted by subscribe() on every (re)connect. Refetch state when you get it. */
  | { type: "reconnected" }
  /** Synthetic, emitted by subscribe() whenever the socket closes without being unsubscribed. */
  | { type: "disconnected" };
