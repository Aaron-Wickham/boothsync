// Mirrors engine/src/boothsync/project/models.py and engine/src/boothsync/jobs/queue.py.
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

export type Role = string;
export type Motion = "fixed" | "mobile" | "gimbal";
export type CameraZoom = "full" | "half" | "off";

export interface Camera {
  id: string;
  label: string;
  role: Role;
  /** the camera's mount (the UI calls it Mount) */
  motion: Motion;
  /** how much of the Motion zoom this camera's cuts take; null/absent follows the mount (cameraZoom) */
  zoom?: CameraZoom | null;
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
  /** What Accept replaced; present only while the accept is the last decision (Undo is allowed). */
  pre_accept?: { status: SyncStatus; accepted_overlaps: string[] } | null;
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
  /** What the Projects home shows (engine boothsync.home); null for an offline project. */
  home?: ProjectHome | null;
}

export type HomeTone = "ok" | "review" | "running" | "muted";

export interface ProjectHome {
  /** the latest save of the project, its edit or an export */
  modified_at: string | null;
  exported_at: string | null;
  /** the music's length (else the master's), s */
  duration_s: number | null;
  songs: number;
  drops: number;
  /** songs and shown drops as fractions of the music */
  strip: { songs: [number, number][]; drops: number[] } | null;
  /** the one next move, and the step it opens */
  stage: { key: string; label: string; tone: HomeTone; step: string };
  /** changes when the picture does; null without footage to show */
  thumb_key: string | null;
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
  /** What was played, in order: sets the song count and names the songs (engine boothsync/tracklist.py). */
  tracklist?: Tracklist | null;
}

export interface Track {
  artist: string | null;
  title: string;
  /** where it starts in the set (seconds), when the list said */
  t: number | null;
  /** SoundCloud: its length and public waveform */
  duration_s?: number | null;
  waveform?: number[] | null;
  /** where its waveform was found in the set (seconds) and how alike (0–1); null = not found clearly */
  found_t?: number | null;
  found_end?: number | null;
  found_score?: number | null;
  /** how it was found: its SoundCloud waveform, or its own file (surer, and it sets where songs start) */
  found_by?: "waveform" | "file" | null;
  /** the user's own copy of the track */
  file?: string | null;
}

export interface SoundCloudStatus {
  connected: boolean;
  /** where to get a key (SoundCloud's developer page) */
  key_help: string;
}

export interface Tracklist {
  tracks: Track[];
  /** "paste" or the SoundCloud link it came from */
  source: string | null;
  /** false: some names are placeholders (SoundCloud shared only the first few) */
  complete: boolean;
}

export type JobKind = "probe" | "proxy" | "sync" | "import" | "place" | "analyze" | "video" | "people" | "tracks" | "render" | "history" | "library" | "lookup";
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

export type PickKind = "files" | "folder" | "audio" | "tracks" | "history";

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
  /** Only when asked for (`{ bands: true }`): per point, the RMS of each band (low < 150 Hz,
   * mid 150-2000 Hz, high > 2000 Hz), each 0..1 normalised by the request's loudest point across all bands. */
  bands?: { low: number[]; mid: number[]; high: number[] };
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
  zoom?: CameraZoom;
  /** "Use in the full set" for a portrait or odd-shaped camera */
  full_set?: boolean;
}

/** Events pushed over /ws. */
export type EngineEvent =
  | { type: "job"; job: Job }
  | { type: "project_changed"; project_id: string }
  /** Synthetic, emitted by subscribe() on every (re)connect. Refetch state when you get it. */
  | { type: "reconnected" }
  /** Synthetic, emitted by subscribe() whenever the socket closes without being unsubscribed. */
  | { type: "disconnected" };

// ---- Music analysis (mirrors engine/src/boothsync/analysis/{store,grid,effective}.py and
// Services.analysis_view in engine/src/boothsync/api/services.py) ----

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
  /** "file": found in a track's own file */
  source: "auto" | "user" | "file";
  moved: boolean;
  /** an analysed drop's own time (what overrides refer to) */
  anchor_t: number | null;
  /** a user bar shift left it off the effective downbeat: untimed until moved onto a bar line */
  off_downbeat: boolean;
  /** the user confirmed its time ("Drop time is right") */
  confirmed: boolean;
  /** a possible drop the user said is "Not a drop": still a possible drop, just marked */
  dismissed: boolean;
  /** how likely a possible drop is a real one, 0–1 (engine structure.SCORE); 1 for one you added. Missing before analysis 3.0. */
  score?: number;
  /** the track files decided it (made a drop, or marked it not one) */
  from_file?: boolean;
}

/** A downbeat where the bass comes back away from any drop or possible drop: maybe a missed drop. */
export interface MissedMoment {
  t: number;
  bar: number;
  song_id: string | null;
}

export interface EffectiveSong {
  id: string;
  start: number;
  end: number;
  bpm: number;
  name: string | null;
}

/** A song's sections, in the order they usually come (engine project/models.py PartKind). */
export type PartKind = "intro" | "verse" | "hook" | "groove" | "build" | "drop" | "breakdown" | "outro" | "mix";
/** Every kind, in song order. */
export const PART_KINDS: PartKind[] = ["intro", "verse", "hook", "groove", "build", "drop", "breakdown", "outro", "mix"];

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
  | "drops_confirmed"
  | "drops_dismissed"
  | "missed_dismissed"
  | "song_maybes_dismissed"
  | "music_bounds"
  /** section edits: {op: "move_edge" | "split" | "delete" | "set_kind", t, to?, kind?} */
  | "part_edits";

/** Every override list (the `restore` op's snapshot; `orphaned` flags may stay, the engine ignores them). */
export type OverridesSnapshot = Partial<Record<OverrideKey, Record<string, unknown>[]>>;

/** PATCH /analysis/overrides ops (engine analysis/effective.py). Times are seconds on the master. */
export type OverrideOp =
  | { op: "add_drop" | "remove_drop" | "promote_drop" | "confirm_drop" | "dismiss_possible" | "dismiss_missed" | "split_song" | "merge_songs" | "dismiss_song_maybe"; t: number }
  | { op: "move_drop"; t: number; to: number }
  | { op: "rename_song" | "rename_part"; t: number; name: string | null }
  | { op: "shift_bars"; start: number; end: number; shift: -1 | 1 }
  | { op: "confirm_bars"; start: number; end: number }
  | { op: "set_music_start" | "set_music_end"; t: number | null }
  /** t: the edge's current time (the right section's start) */
  | { op: "move_part_edge"; t: number; to: number }
  | { op: "split_part"; t: number; kind?: PartKind }
  /** t: inside the section; it joins the one before */
  | { op: "delete_part"; t: number }
  | { op: "set_part_kind"; t: number; kind: PartKind }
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
  /** maybe-missed drops (bass comes back away from any drop), loudest jump first, at most 8 */
  missed: MissedMoment[];
  /** possible song changes (downbeat times): a change in sound too faint to split on its own. Missing before analysis 3.0. */
  song_maybes?: number[];
  /** the tracklist and the songs disagree on how many there are: what to do about it */
  tracklist_note?: string | null;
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
  code?: "model_unavailable" | "model_download_failed" | "unreadable_analysis";
}

/**
 * GET /api/projects/{id}/analysis: the effective analysis with a `status`, or the status alone
 * (pending, running and failed without data; stale for another master path).
 */
export type AnalysisView = AnalysisJobState & {
  status: AnalysisStatus;
  /** with data only: true when it is an analysis of the current master (editable even if a re-run failed) */
  current?: boolean;
  /** why a stale analysis is out of date: "version" (BoothSync's analysis improved; same master) or "master" */
  stale_reason?: "version" | "master" | null;
} & Partial<AnalysisData>;

// ---- The generated edit (mirrors engine/src/boothsync/edit/models.py, project EditSettings and
// the view of engine/src/boothsync/api/edit_service.py) ----

/**
 * hand: an edge the user placed (set length, move edge, split); song: a song's start; continue: not a cut,
 * the camera before carrying on into its next file (one shot record per file; same camera as the shot before)
 */
export type CutKind = "start" | "beat" | "kick" | "drop" | "lock" | "hand" | "song" | "handover" | "hold" | "continue";
/** the settings level a cut's rate came from, most specific first */
export type RateLevel = "section" | "kind" | "song" | "set";
export type ShotFlag = "no_footage" | "only_footage" | "held_ratio" | "held_unsure" | "held_frame";

export type EffectKind = "motion";

/** One effect event on a shot (engine/src/boothsync/edit/models.py ShotEffect). */
export interface ShotEffect {
  kind: EffectKind;
  start: number;
  end: number;
  /** Motion: z, the zoom amount (the scale difference). */
  amount: number;
  /** the scale at the event's start and end (one is 1, the other 1 + the zoom); a cut holding a drop past its start has two events, split at the drop */
  scale_from: number | null;
  scale_to: number | null;
}

export interface EffectSetting {
  on: boolean;
  /** 0..100, step 5 in the UI */
  intensity: number;
}

/** A time inside a part resolves to the containing part at read time. */
export interface PartEffects {
  t: number;
  effects: Partial<Record<EffectKind, EffectSetting>>;
}

/** Motion for one song. `t` is a time inside the song (the UI writes its midpoint), resolved to the containing song. */
export interface SongEffects {
  t: number;
  motion: EffectSetting;
}

/** Motion's ladder, most specific first: a cut's own (Shot.motion), the section's (`parts`), the
 *  part kind's (`kinds`), the song's (`songs`), the whole set's (`motion`). Cut, section and kind
 *  are absolute; song and whole set are scaled by the part's factor (engine/src/boothsync/edit/effects.py). */
export interface EffectSettings {
  motion: EffectSetting;
  parts: PartEffects[];
  kinds: Partial<Record<PartKind, EffectSetting>>;
  songs: SongEffects[];
}

/** PATCH /edit/effects: any kinds; `parts` and `songs` replace the whole list, `kinds` the whole dict */
export type EffectSettingsPatch = Partial<EffectSettings>;

/** engine/src/boothsync/defaults.py ProjectDefaults (parts is always empty) */
export interface ProjectDefaults {
  energy: 0.5 | 1 | 2;
  /** the shot plan new projects start on (older engines: absent) */
  plan?: ShotPlan;
  effects: EffectSettings;
}

/** engine/src/boothsync/clips.py ClipView */
export interface Clip {
  id: string;
  start: number;
  end: number;
  name: string;
  auto_name: boolean;
  source: "drop" | "span";
  song_id: string | null;
  song_label: string;
  drop_n: number | null;
  bars: number | null;
  /** a drop clip whose drop is gone from the song map */
  drop_missing: boolean;
  /** a drop clip's anchor time; with created_at it lets the UI send `restore` for undo / redo */
  drop_t: number | null;
  created_at: string;
  /** end - start */
  seconds: number;
  /** 15 to 60 seconds: its edit can be made and exported */
  in_range: boolean;
  /** it has an edit and the set moved under it */
  stale: boolean;
  has_edit: boolean;
  export_state: "never" | "current" | "changed";
  /** the music's fade out at the clip's end, 0 to 4 s in 0.5 steps */
  fade_out_s: number;
  /** the clip's own edit settings as stored (null until its edit is first made); undo sends them back */
  edit_settings: EditSettings | null;
  effect_settings: EffectSettings | null;
  /** the clip's last export as stored (null: never exported); undo sends it back */
  last_export: LastExport | null;
  /** the picture thumbnail's cache key (api.clipThumbUrl); null: its first cut has no picture yet */
  thumb_key?: string | null;
  /** how good a clip its drop makes, 0-1 (how big it lands, the build into it); null: a range, or its drop is gone */
  score?: number | null;
  /** 1 = the best score of the set's clips; null without a score */
  rank?: number | null;
}

export type ClipOp =
  | { op: "add_drop"; t: number }
  | { op: "add_span"; start: number; end: number; name?: string | null }
  | { op: "rename"; id: string; name: string | null }
  | { op: "remove"; id: string }
  /** 0 to 4 s in steps of 0.5 */
  | { op: "set_fade_out"; id: string; seconds: number }
  /** a clip for each visible drop without one; `added` is then the list of new ids */
  | { op: "add_every_drop" }
  /** undo / redo: put this whole bank back (the engine's stored shape; extra fields ignored by the view) */
  | { op: "restore"; clips: ClipRecord[] };

/** a clip as stored in project.json (what `restore` takes) */
export interface ClipRecord {
  id: string;
  start: number;
  end: number;
  name: string | null;
  source: "drop" | "span";
  drop_t: number | null;
  created_at: string;
  fade_out_s: number;
  edit_settings: EditSettings | null;
  effect_settings: EffectSettings | null;
  last_export: LastExport | null;
}

/** engine/src/boothsync/project/models.py LastExport */
export interface LastExport {
  path: string;
  at: string;
  fingerprint: string;
}

export interface ClipsResult {
  clips: Clip[];
  /** id of the clip the last add op made, else null; after add_every_drop the list of ids it added (maybe empty) */
  added: string | string[] | null;
  /** id of the clip an add_drop found already saved (nothing was added), else null */
  existing: string | null;
}

export interface Shot {
  start: number;
  end: number;
  /** a no_footage shot may carry a camera without (all of its) picture */
  camera_id: string | null;
  recording_id: string | null;
  locked: boolean;
  part_id: string | null;
  cut: CutKind;
  /** beats per shot that placed this shot's start; null for a forced / start / lock / hand cut and old edits */
  rate?: number | null;
  /** where `rate` came from; null whenever `rate` is */
  level?: RateLevel | null;
  /** time-weighted alive of the camera over the shot, 0..1 (0 for no_footage) */
  alive: number;
  flags: ShotFlag[];
  /** beat-locked effect events on this shot, clipped to it (evaluated by lib/effects.ts) */
  effects: ShotEffect[];
  /** this cut's own Motion (set_motion); null = from the settings. Absent on edits saved before Phase 4c. */
  motion?: EffectSetting | null;
  /** this cut's own vertical framing (set_framing, a clip's edit); null = the camera's. Absent on older edits. */
  framing?: Framing | null;
  /** the zoom direction a locked cut (or one with its own Motion) keeps across re-rolls; null otherwise */
  zoom_dir?: "in" | "out" | null;
  /** held_frame: seconds into recording_id of the still frame shown (no camera has picture here); null otherwise */
  hold?: number | null;
}

export interface CameraShare {
  camera_id: string;
  /** fraction 0..1 */
  target: number;
  /** fraction 0..1 of the set's duration */
  actual: number;
  no_footage_s: number;
}

export interface EditStats {
  /** 0..100 */
  alive: number;
  shots: number;
  median_shot_beats: number;
  shares: CameraShare[];
}

export interface EditNote {
  code: string;
  text: string;
  camera_id: string | null;
}

export type PartRate = 2 | 4 | 8 | 16 | 32;

export interface PartOverride {
  /** a time inside the part */
  t: number;
  rate?: PartRate | null;
  ratios?: Record<string, number> | null;
}

/** "All drops" and the like: rate and ramp are scaled by Energy; a rate replaces a build's ramp */
export interface KindOverride {
  rate?: PartRate | null;
  /** builds only: [first quarter, last quarter] beats per shot (default 16 -> 2) */
  ramp?: [PartRate, PartRate] | null;
  ratios?: Record<string, number> | null;
}

export interface SongOverride {
  /** a time inside the song */
  t: number;
  rate?: PartRate | null;
  ratios?: Record<string, number> | null;
}

/** Most specific wins: section (part_overrides) > kind > song > whole set. */
export type ShotPlan = "club" | "crowd" | "dj" | "even";

export interface EditSettings {
  energy: 0.5 | 1 | 2;
  /** which camera roles each kind of section favours (engine edit/plans.py); "even" = the mix alone. Missing = "even". */
  plan?: ShotPlan;
  /** camera id -> shot-size target, percent */
  ratios: Record<string, number>;
  part_overrides: PartOverride[];
  /** a PATCH replaces the whole map */
  kind_overrides: Partial<Record<PartKind, KindOverride>>;
  /** a PATCH replaces the whole list */
  song_overrides: SongOverride[];
}

export type EditSettingsPatch = Partial<EditSettings>;

export interface Edit {
  schema_version: 1;
  created_at: string;
  seed: number;
  inputs_hash: string;
  settings: EditSettings;
  shots: Shot[];
  stats: EditStats;
  notes: EditNote[];
}

export type EditStatus = "none" | "ready" | "stale" | "blocked";
export type FootageStatus = "pending" | "running" | "done" | "failed" | "no_proxy";

export interface EditView {
  status: EditStatus;
  edit: Edit | null;
  settings: EditSettings;
  effects: EffectSettings;
  /** footage-check state by recording id */
  footage: Record<string, FootageStatus>;
  blocked_reason: "no_analysis" | "no_synced_camera" | null;
  /** edit_unreadable: the saved edit.json could not be read (status none) */
  warning: { code: string; text: string } | null;
  /** a clip's edit only: the clip's span as it is now */
  clip?: ClipSpan;
}

/** engine/src/boothsync/api/clip_edit_ops.py clip_json */
export interface ClipSpan {
  id: string;
  start: number;
  end: number;
  seconds: number;
  /** 15 to 60 seconds */
  in_range: boolean;
}

export interface EditRange {
  start: number;
  end: number;
}

export interface GenerateBody {
  reroll?: EditRange | "all";
  /** Update edit: keep the seed */
  keep_seed?: boolean;
  /** a clip's edit: the set's current cuts over the clip's span (fresh, with a `fresh_not_copied` note, when the set has none there) */
  copy?: boolean;
}

export type ShotOp =
  | { op: "lock"; start: number; end: number }
  | { op: "unlock"; start: number; end: number }
  | { op: "set_camera"; t: number; camera_id: string }
  /** the shot at t gets exactly `beats` beats (>= 1); its end edge moves, the next shot absorbs it */
  | { op: "set_length"; t: number; beats: number }
  /** the cut edge within half a beat of t moves to the beat nearest `to` */
  | { op: "move_edge"; t: number; to: number }
  /** the shot at t splits at the beat nearest t */
  | { op: "split"; t: number }
  /** the shot at t absorbs the next one, keeping its camera */
  | { op: "merge_next"; t: number }
  /** the shot at t gets its own Motion (null clears it); it is locked */
  | { op: "set_motion"; t: number; motion: EffectSetting | null }
  /** a clip's edit: new ends, each snapped to the nearest grid beat (15 to 60 s); a dropped locked cut gets a `cut_dropped` note */
  | { op: "set_span"; start: number; end: number }
  /** a clip's edit: the shot at t gets its own vertical framing (null: the camera's); it is locked */
  | { op: "set_framing"; t: number; framing: Framing | null }
  /** undo / redo: put this edit's shots, settings and seed back */
  | { op: "restore"; edit: Edit };

// ---- Vertical framing (GET/PATCH /api/projects/:id/framing, people) ----

/** engine/src/boothsync/project/models.py Framing: where the 9:16 window sits across a landscape picture */
export interface Framing {
  mode: "fixed" | "follow";
  /** the window's centre across the picture, 0 = left edge, 1 = right edge */
  x: number;
}

/** whether a camera's footage has been looked through for people (Follow the DJ needs it) */
export type PeopleState = "none" | "running" | "done" | "failed";

export interface FramingState {
  /** camera id -> its framing for every clip */
  framing: Record<string, Framing>;
  people: Record<string, PeopleState>;
}

/** PATCH /framing: per camera, the fields to replace */
export type FramingPatch = Record<string, Partial<Framing>>;

/** engine/src/boothsync/edit/people.py Box: one person seen in a frame, as picture fractions */
export interface PeopleBox {
  /** centre across the picture, 0..1 */
  x: number;
  /** width, fraction of the picture width */
  w: number;
  /** height, fraction of the picture height */
  h: number;
  conf: number;
}

/** GET /people/{rec_id}: `samples[i]` are the people seen at i / rate seconds of the recording */
export interface PeopleSamples {
  rate: number;
  samples: PeopleBox[][];
}

// ---- Premiere export (GET/PATCH /api/projects/:id/export) ----

export type ExportBlockedReason = "no_analysis" | "no_synced_camera" | "no_edit" | "edit_stale" | "master_offline" | "music_too_short";

/** The settings the Export panel edits (the engine's ExportSettings minus `last_export`). */
/** How loud the room camera's crowd sits under the master during the music (engine CROWD_DB). */
export type CrowdLevel = "off" | "low" | "medium" | "high" | "custom";

export interface ExportSettings {
  lead_s: number;
  tail_s: number;
  room_camera_id: string | null;
  crowd_level: CrowdLevel;
  /** dB under the master when crowd_level is "custom" (-30 to 0) */
  crowd_custom_db: number;
  picture_fade_s: number;
  room_fade_s: number;
  crossfade_s: number;
}

/** What lead and tail come to once clamped to the camera's footage; null while the export is blocked. */
export interface ExportEffective {
  lead_s: number;
  tail_s: number;
  start: number;
  end: number;
  lead_clamped: boolean;
  tail_clamped: boolean;
}

export interface ExportLimits {
  lead_min: number;
  lead_max: number;
  tail_min: number;
  tail_max: number;
}

/** A camera that can be the room sound. */
export interface RoomCamera {
  camera_id: string;
  label: string;
  has_sound: boolean;
  lead_max_s: number;
  tail_max_s: number;
}

export interface ExportView {
  status: "ready" | "blocked";
  blocked_reason: ExportBlockedReason | null;
  settings: ExportSettings;
  effective: ExportEffective | null;
  limits: ExportLimits | null;
  /** [M0, M1]: where the music starts and ends, in master seconds */
  music: [number, number] | null;
  cameras: RoomCamera[];
  room_camera_id: string | null;
  last_export: LastExport | null;
  done: boolean;
  /** the YouTube chapter list (engine export/chapters.py); null unless ready, and may be null when ready */
  chapters: Chapters | null;
  /** where Hear it plays the crowd: the first drop (its name), else the middle of the music; null before analysis */
  crowd: { at: number; drop_name: string | null } | null;
  colour: ColourView;
}

/** A Lumetri Color's Basic Correction as written into the XML. */
export interface Lumetri {
  temperature: number;
  tint: number;
  exposure: number;
}

export interface ColourCamera {
  camera_id: string;
  status: "reference" | "matched" | "unchanged" | "log" | "too_little";
  /** the camera's line in words ("Cooler, a little brighter") */
  line: string;
  lumetri: Lumetri | null;
}

/** Matched camera colour: the switch, the reference (chosen or the default) and, only when on, each camera. */
export interface ColourView {
  on: boolean;
  reference_id: string | null;
  cameras: ColourCamera[];
}

/** The crowd sound every clip gets; no camera = the full set's room camera. */
export interface ClipCrowd {
  camera_id: string | null;
  level: CrowdLevel;
  /** dB under the master when level is "custom" (-30 to 0) */
  custom_db: number;
}

/** One YouTube chapter: a song, at its frame in the exported sequence. */
export interface ChapterLine {
  frame: number;
  /** whole seconds into the video (floored) */
  seconds: number;
  /** "M:SS" or "H:MM:SS" */
  time: string;
  /** the song's name, else "Song N" */
  title: string;
  /** 0-based index into the effective analysis's songs, sorted by start (edits.renameSong's index) */
  song_index: number;
  /** false: the song has no name of its own and `title` is "Song N" */
  named: boolean;
}

export interface Chapters {
  lines: ChapterLine[];
  /** exactly what Copy puts on the clipboard and the .txt holds */
  text: string;
  /** enough chapters for YouTube to show them (3 or more) */
  ok: boolean;
  notes: string[];
}

export interface ExportResult {
  path: string;
  warnings: string[];
  /** the YouTube chapters .txt written beside the XML, or null when it couldn't be */
  chapters_path?: string | null;
  /** the sequence as the XML writes it: frame size, rate (29.97 for 30 NTSC) and length in seconds */
  sequence?: ExportSequenceFacts;
  /** how many song and drop markers the XML carries */
  markers?: { songs: number; drops: number };
}

/** engine api/export.py sequence_facts */
export interface ExportSequenceFacts {
  width: number;
  height: number;
  fps: number;
  duration_s: number;
}

/** GET /api/system/premiere: whether Premiere Pro is on this Mac, and the newest one's name */
export interface PremiereInfo {
  installed: boolean;
  name: string | null;
}

/** POST /export/clips: one vertical sequence per exported clip, all in one file */
export interface ClipsExportResult {
  path: string;
  exported: string[];
  /** clips left out, with why in plain words */
  skipped: { id: string; name: string; reason: string }[];
  warnings: string[];
}

/** A dropped set folder, sorted by the engine (boothsync.setfolder): Import shows it, then adds it. */
export interface FolderPlan {
  folder: string;
  master: { path: string; duration_s: number } | null;
  cameras: { label: string; device: string; files: string[]; clips: number; duration_s: number; include: boolean }[];
  tracks: string[];
  left_out: { long_audio: number; unreadable: number; over_limit: number };
  /** subfolders with nothing to import, and why in a few words ("empty") */
  skipped?: { folder: string; reason: string }[];
}

/** DELETE /api/projects/{id}: the project is off the list; `folder` is where it still is. */
export interface RemovedProject {
  ok: true;
  folder: string;
}

/** DELETE …/tracklist: the list as it was (null when there was none), for PUT …/tracklist/restore. */
export interface RemovedTracklist {
  ok: true;
  removed: Tracklist | null;
}

// ---- Cut features and Motion styles (engine EditSettings / EffectSettings, edit/models.py Shot, ShotEffect) ----
// (appended: these merge into the interfaces above, so the blocks above stay as they were)

/** How a Motion event moves beyond a straight zoom about the middle (engine MotionStyle). */
export type MotionStyle = "aim" | "pan" | "snap" | "pulse" | "whip" | "flash";

/** One key of a Motion event's path: straight lines through these. x, y: the window's centre as a fraction of the picture (0.5 = the middle). */
export interface MotionKey {
  /** master seconds */
  t: number;
  scale: number;
  x: number;
  y: number;
}

export interface ShotEffect {
  /** null: a plain zoom about the middle. "flash": a white flash into a drop (no scale; `amount` is its peak, 0..1) */
  style?: MotionStyle | null;
  /** the event's path when it is more than one straight zoom about the middle; absent on older edits */
  keys?: MotionKey[] | null;
}

export interface EditSettings {
  /** a drop opens on the DJ for a bar or two (default on) */
  hero_drops?: boolean;
  /** the last bar before a drop flips between two cameras on every beat (default off) */
  strobe?: boolean;
  /** busier bars get shorter shots, calmer ones longer (default on) */
  pace_from_energy?: boolean;
  /** crowd only while it moves, crowd shots short, a wide shot every few close ones (default on) */
  role_rules?: boolean;
}

/** Into each drop: nothing, a white flash, or a fast whip move. */
export type DropIn = "off" | "flash" | "whip";

export interface EffectSettings {
  /** zooms close in on where the DJ stands (default on) */
  aim_at_dj?: boolean;
  /** wide shots drift slowly sideways (default on) */
  pan_wides?: boolean;
  /** a quick zoom on the hit of each drop (default off) */
  snap_on_drop?: boolean;
  /** a small push on every beat of a drop (default off) */
  beat_pulse?: boolean;
  drop_in?: DropIn;
}

/** POST …/edit/shuffle: up to three different cuts of the range (widened to whole shots), nothing saved. */
export interface ShuffleChoice {
  seed: number;
  /** the choice's shots over the range */
  shots: Shot[];
}

export interface ShuffleResult {
  start: number;
  end: number;
  choices: ShuffleChoice[];
}

// ---- Export sound and other outputs (engine api/export_features.py; appended: these merge into the interfaces above) ----

/** How the crowd bed loses the PA: the master subtracted, or a high-pass filter. */
export type PaMethod = "subtract" | "high_pass";
/** A loudness target: none, YouTube's −14 LUFS, or the custom value. */
export type LoudnessMode = "off" | "youtube" | "custom";
/** The direct MP4 render's picture codec. */
export type RenderCodec = "h264" | "hevc";

export interface ExportSettings {
  crowd_remove_pa?: boolean;
  crowd_pa_method?: PaMethod;
  crowd_ride?: boolean;
  loudness?: LoudnessMode;
  /** LUFS, −30 to −6, used when loudness is "custom" */
  loudness_custom_lufs?: number;
  song_sequences?: boolean;
  multicam_sequence?: boolean;
  posters?: boolean;
  render_codec?: RenderCodec;
}

/** One camera scored as the room mic (export/room_mic.py), best first; `auto` is the one Auto picks. */
export interface RoomMic {
  camera_id: string;
  label: string;
  measured: boolean;
  /** 0–1, higher is better */
  score: number;
  coverage: number;
  clipped: number;
  rumble: number;
  level_swing_db: number;
  parts: Record<string, number>;
  /** the measures that cost it, in words ("Sound for 80% of the music") */
  why: string[];
  auto: boolean;
}

export interface ExportView {
  /** every camera with sound scored as the room mic; empty with fewer than two such cameras */
  room_mics?: RoomMic[];
}

export interface Camera {
  /** metres from the speakers (0–200): the export moves its picture back by distance / 343 s */
  mic_distance_m?: number;
}

/** GET …/export/cameras/{cam}/mic-delay: measured from lights following the music; null with a reason when it can't be told. */
export interface MicDelay {
  camera_id: string;
  delay_ms: number | null;
  distance_m: number | null;
  windows: { at: number; lag_ms: number; corr: number; prominence: number }[];
  reason: string | null;
}

/** The mix's loudness: measured before the trim, and where the trim lands it. */
/** GET /export/progress: what a full-set export under way is doing ("Crowd sound", "Loudness", "Writing files", "Posters"). */
export interface ExportProgress {
  running: boolean;
  step: string;
  /** 0..1 over the whole export */
  progress: number;
}

export interface LoudnessInfo {
  target: number;
  measured_lufs: number | null;
  measured_true_peak_db: number | null;
  trim_db: number;
  lufs: number | null;
  true_peak_db: number | null;
  peak_limited: boolean;
}

/** The text files written beside a full-set export, and its posters. */
export interface ExportFiles {
  tracklist?: string;
  srt?: string;
  vtt?: string;
  markers?: string;
  posters?: string[];
}

export interface ExportResult {
  /** every sequence in the file: the full set, then one per song, then "all cameras" */
  sequences?: string[];
  files?: ExportFiles;
  loudness?: LoudnessInfo | null;
}

export interface ClipCrowd {
  remove_pa?: boolean;
  ride?: boolean;
  loudness?: LoudnessMode;
  loudness_custom_lufs?: number;
}

export interface ClipsExportResult {
  posters?: string[];
  loudness?: (LoudnessInfo & { id: string })[];
}

/** POST …/export/fcpxml: a Resolve / Final Cut file beside the XMLs. */
export interface FcpxmlResult {
  path: string;
  sequences: string[];
  warnings: string[];
}

/** GET …/export/render/{job}: the finished MP4. */
export interface RenderResult {
  path: string;
  seconds: number;
  encoder: string;
  frames: number;
  notes: string[];
}

// ---- Music features (engine boothsync/api/music_features.py) ----
// The analysis view's drops, songs and the tracklist carry more since the music features: merged into the
// interfaces above so their own blocks stay as they were.

/** How a drop was found (engine structure.Drop.shape): the low end returns, after a kick roll, or after a break. */
export type DropShape = "return" | "roll" | "break";

/** What leads into a drop (engine analysis/builds.BuildInfo). */
export interface DropBuild {
  start: number | null;
  bars: number | null;
  roll: number;
  sweep: number;
  riser: number;
  gap: number;
  strength: number;
}

export interface EffectiveDrop {
  shape?: DropShape;
  /** how big it lands, 0–1 (the music only); null without stored features */
  intensity?: number | null;
  build?: DropBuild | null;
  build_bars?: number | null;
  /** what the user's answers say (0–1), when learning is in use */
  learned?: number | null;
}

export interface EffectiveSong {
  /** Camelot ("8A") */
  key?: string | null;
  /** "A minor" */
  key_name?: string | null;
  /** 0–1, how clear */
  key_confidence?: number | null;
}

export interface Track {
  /** its score less its best fit elsewhere (0–1) */
  found_margin?: number | null;
  /** every stretch it is heard in the set (master s) */
  heard_spans?: [number, number][];
  /** a file a DJ history named for it, not yet found in the set */
  file_hint?: string | null;
}

/** How a DJ history's times were put on the set's clock. */
export interface HistoryAlignment {
  /** rekordbox_xml, rekordbox_txt, serato_csv, traktor_nml, cue */
  format: string;
  offset_s: number;
  confidence: "high" | "medium" | "low";
  anchors: number;
  spread_s: number | null;
  /** false: the history had no times (an order only) */
  timed: boolean;
}

export interface Tracklist {
  /** from a DJ history: how its times were put on the set's */
  alignment?: HistoryAlignment | null;
}

/** GET /api/music/learning: the answers counted now, and the model learned from them (it keeps itself up to date) */
export interface MusicLearning {
  enabled: boolean;
  /** drop answers across every project (not forgotten) */
  answers: number;
  positives: number;
  projects: number;
  trained_at: string | null;
  /** answers the kept model was learned from */
  trained_on: number;
  /** answers needed before it is used */
  needed: number;
  in_use: boolean;
  /** learning again in the background */
  updating: boolean;
  share: number;
}

/** Whether an online lookup would run (engine acoustid.available). */
export interface LookupAvailability {
  ready: boolean;
  key_set: boolean;
  /** Chromaprint's fpcalc is installed */
  fpcalc: boolean;
  detail: string | null;
}

/** GET /api/music/settings (the AcoustID key only as `acoustid_key_set`). */
export interface MusicSettingsView {
  learn_from_answers: boolean;
  library_folder: string | null;
  acoustid_key_set: boolean;
  learning: MusicLearning;
  library: { folder: string | null; indexed: number; failed: number };
  lookup: LookupAvailability;
}

export interface MusicSettingsPatch {
  learn_from_answers?: boolean;
  library_folder?: string | null;
  /** "" clears it */
  acoustid_key?: string;
}

/** GET …/music/drops: one drop, its intensity with the crowd blended in when a room camera heard it. */
export interface MusicDrop {
  id: string;
  t: number;
  visible: boolean;
  kind: DropKind;
  shape: DropShape;
  confidence: DropConfidence;
  score: number;
  intensity: number | null;
  crowd: number | null;
  build: DropBuild | null;
  build_bars: number | null;
  /** 1 = the most intense of the shown drops */
  rank?: number;
}

/** GET …/music/tracks: one tracklist entry's match. */
export interface MusicTrack {
  index: number;
  name: string;
  t: number | null;
  found_t: number | null;
  found_end: number | null;
  found_by: "waveform" | "file" | null;
  score: number | null;
  margin: number | null;
  /** how sure its place is; null: not found, or found before margins were kept */
  sure: "high" | "medium" | "low" | null;
  heard_spans: [number, number][];
  file: string | null;
  file_hint: string | null;
}

/** One thing the continuity check (engine edit/continuity.py) found in the final cut: show `text` as sent. */
export type IssueKind =
  | "same_camera"
  | "jump"
  | "sliver"
  | "edge_frames"
  | "bad_frames"
  | "held_frame"
  | "unsynced"
  | "soft_zoom"
  | "odd_aspect"
  | "frame_rate";

export interface Issue {
  kind: IssueKind;
  /** master seconds: where the playhead jumps */
  t: number;
  end: number;
  /** one short line */
  text: string;
  camera_id: string | null;
}

export interface EditView {
  /** what the continuity check found in this edit (none: nothing to look at) */
  issues?: Issue[];
  /** recordings left out of the automatic edit until they are synced or confirmed */
  waiting_sync?: number;
}

export interface ExportView {
  issues?: Issue[];
}

export interface ColourView {
  /** the cameras look clearly different while Match colour is off */
  suggest?: boolean;
}

export interface Camera {
  /** in the full set's automatic edit: null/absent = by its shape (portrait or odd-shaped left out) */
  full_set?: boolean | null;
}
