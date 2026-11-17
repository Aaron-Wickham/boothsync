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
  /** The song map edits on the current master (engine AnalysisOverrides; absent in older payloads). */
  analysis_overrides?: OverridesSnapshot;
}

export type JobKind = "probe" | "proxy" | "sync" | "import" | "place" | "analyze" | "video";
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

// ---- Music analysis (mirrors engine/src/setcut/analysis/{store,grid,effective}.py and
// Services.analysis_view in engine/src/setcut/api/services.py) ----

export interface GridBeat {
  t: number;
  /** 1-based count of downbeats; 0 before the first downbeat */
  bar: number;
  /** 1..4 */
  beat_in_bar: number;
  confidence: number;
}

/** [start, end] seconds on the master */
export type Span = [number, number];

export interface Grid {
  beats: GridBeat[];
  /** (t, bpm) at each downbeat */
  tempo: [number, number][];
  /** beat could not be tracked: no cut is ever placed inside */
  unsure: Span[];
  /** always empty (schema stability) */
  repaired: Span[];
  /** bar phase uncertain, beat timing trusted */
  contested: Span[];
  /** (start, end, offset_ms): stretches the aligner moved */
  shifted: [number, number, number][];
}

export interface GridStats {
  beats: number;
  bars: number;
  music_start: number;
  music_end: number;
  unsure_s: number;
  unsure_frac: number;
  contested_s: number;
  shifted: number;
  bpm_min: number | null;
  bpm_max: number | null;
  bpm_median: number | null;
}

export interface AnalysisStamp {
  master_path: string;
  master_mtime_ns: number | null;
  analysis_version: string;
}

export type DropConfidence = "high" | "medium" | "low";
export type DropKind = "full" | "bass_only" | "kick_only";

export interface EffectiveDrop {
  /** d{n}: renumbered after every edit; never keep it */
  id: string;
  t: number;
  bar: number;
  confidence: DropConfidence;
  kind: DropKind;
  beat_unsure: boolean;
  phase_contested: boolean;
  absence_bars: number;
  promoted: boolean;
  timed: boolean;
  /** shown as a drop (and makes parts): full + high, promoted, or user-added; else a possible drop */
  visible: boolean;
  source: "auto" | "user";
  moved: boolean;
  /** an analysed drop's own time (what overrides refer to) */
  anchor_t: number | null;
  /** a user bar shift left it off the effective downbeat: untimed until moved onto a bar line */
  off_downbeat: boolean;
  /** the user confirmed its time ("Drop time is right") */
  confirmed: boolean;
}

export interface EffectiveSong {
  id: string;
  start: number;
  end: number;
  bpm: number;
  name: string | null;
}

export type PartKind = "calm" | "build" | "drop" | "groove" | "mix";

export interface EffectivePart {
  id: string;
  kind: PartKind;
  start: number;
  end: number;
  song_id: string | null;
  name: string | null;
}

/** One stored override with its `orphaned` flag (its target is gone; it has no effect). */
export type OverrideEntry = Record<string, unknown> & { orphaned: boolean };

export type OverrideKey =
  | "drops_added"
  | "drops_removed"
  | "drops_moved"
  | "drops_promoted"
  | "song_splits"
  | "song_merges"
  | "names"
  | "bar_shifts"
  | "bars_confirmed"
  | "drops_confirmed";

/** Every override list (the `restore` op's snapshot; `orphaned` flags may stay, the engine ignores them). */
export type OverridesSnapshot = Partial<Record<OverrideKey, Record<string, unknown>[]>>;

/** PATCH /analysis/overrides ops (engine analysis/effective.py). Times are seconds on the master. */
export type OverrideOp =
  | { op: "add_drop" | "remove_drop" | "promote_drop" | "confirm_drop" | "split_song" | "merge_songs"; t: number }
  | { op: "move_drop"; t: number; to: number }
  | { op: "rename_song" | "rename_part"; t: number; name: string | null }
  | { op: "shift_bars"; start: number; end: number; shift: -1 | 1 }
  | { op: "confirm_bars"; start: number; end: number }
  | { op: "restore"; overrides: OverridesSnapshot };

/** EffectiveAnalysis.model_dump(mode="json") */
export interface AnalysisData {
  schema_version: 1;
  stamp: AnalysisStamp;
  created_at: string;
  duration_s: number;
  music_span: Span;
  device: string;
  grid: Grid;
  grid_stats: GridStats;
  /** (bar, 0..1) per effective bar */
  energy: [number, number][];
  mix: Span[];
  drops: EffectiveDrop[];
  songs: EffectiveSong[];
  parts: EffectivePart[];
  overrides: Partial<Record<OverrideKey, OverrideEntry[]>>;
  /** seconds per pipeline stage */
  timings: Record<string, number>;
}

export type AnalysisStatus = "pending" | "running" | "failed" | "stale" | "ready";

/** Job state merged into GET /analysis (Services._job_state) plus the status-only details. */
export interface AnalysisJobState {
  job_id?: string;
  /** 0..1, while the job is queued or running */
  progress?: number;
  message?: string;
  /** the job error, or "no_master" / "master_offline" on a status-only pending */
  detail?: string;
  code?: "model_unavailable" | "unreadable_analysis";
}

/**
 * GET /api/projects/{id}/analysis: the effective analysis with a `status`, or the status alone
 * (pending, running and failed without data; stale for another master path).
 */
export type AnalysisView = AnalysisJobState & {
  status: AnalysisStatus;
  /** with data only: true when it is an analysis of the current master (editable even if a re-run failed) */
  current?: boolean;
} & Partial<AnalysisData>;
