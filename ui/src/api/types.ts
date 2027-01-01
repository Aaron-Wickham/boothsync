// Mirrors engine/src/boothsync/project/models.py and engine/src/boothsync/jobs/queue.py.
// Field names stay snake_case. Datetimes arrive as ISO-8601 strings.

export interface Fps {
  num: number;
  den: number;
}

export type LogProfileId =
  | "gp_log" | "gp_log2" | "slog3" | "slog2" | "apple_log" | "vlog" | "clog3" | "clog2" | "dlog" | "dlog2" | "dlog_m"
  | "slog3_sg3" | "clog" | "nlog" | "flog" | "flog2" | "flog2c" | "apple_log2" | "samsung_log" | "ilog" | "bmd5" | "llog" | "omlog" | "logc3" | "logc4" | "log3g10"
  /** flat, nobody knows whose */
  | "log";
/** graded: only ever chosen by hand, a look is in the picture already */
export type ColorProfile = "standard" | "graded" | "hdr_hlg" | "hdr_pq" | "sdr_2020" | "sdr_p3" | "unknown" | LogProfileId;

/** engine/src/boothsync/project/models.py Aim: how a cut of a 360 angle looks */
export interface Aim {
  mode: "hold" | "follow" | "move";
  view: SphereView;
  /** where a move ends */
  end?: SphereView;
}

/** Where an angle of a 360 camera looks, in degrees (engine View): yaw to the right, pitch up, roll clockwise; `fov`: how
 * much the longer side of the frame takes in. Drawn by lib/sphere.ts. */
export interface SphereView {
  yaw: number;
  pitch: number;
  roll: number;
  fov: number;
}

/** engine Lenses: where the pictures of both lenses are, and how each one bends the room. The engine puts them together. */
export interface Lenses {
  kind: "beside" | "tracks" | "files";
  order: number[];
  /** the name of the second lens's file, in the same folder */
  other?: string;
  side: number;
  pair: Lens[];
}

export interface Lens {
  xi: number | null;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  k: number[];
  p: number[];
  turn: number[];
}

export interface MediaInfo {
  path: string;
  duration_s: number;
  width: number;
  height: number;
  fps: Fps | null;
  video_codec: string | null;
  bit_depth: number | null;
  aspect_label: string;
  /** squeezed pixels ("4:3"): width is as shown; absent when square */
  pixel_aspect?: string;
  /** squeezed pixels: the width and height it is stored at */
  stored_size?: [number, number];
  /** 360 footage: the size of the whole picture; `width` and `height` are then the flat one an angle is made as */
  sphere?: [number, number];
  /** 360 footage straight from the camera, as its two lenses filmed it: only its preview can be shown */
  lenses?: Lenses;
  /** filmed as half pictures: the one shown first; absent for whole frames */
  interlaced?: "top" | "bottom";
  color_profile: ColorProfile;
  color_confidence: number;
  has_audio: boolean;
  audio_sample_rate: number | null;
  creation_time: string | null;
  camera_model: string | null;
  is_gopro: boolean;
  variable_fps: boolean;
  /** The next four are for Import's Details: absent or null in older projects, or when the file doesn't say. */
  audio_channels?: number | null;
  color_transfer?: string | null;
  color_primaries?: string | null;
  /** the file's number range; absent in older projects */
  color_range?: "tv" | "pc" | null;
  /** The log curve the file names itself ("S-Log3"), never a guess from the picture. */
  log_profile?: string | null;
  /** the file's own YUV matrix, "untagged" when it names none; absent in projects made before it was read */
  color_space?: string | null;
  /** nothing in the file says how it was filmed: the likely answer; absent = settled */
  color_ask?: ColorProfile | null;
  /** recorded in floating point: it can't distort by being too loud */
  audio_float?: boolean;
}

export interface Recording {
  id: string;
  files: string[];
  media: MediaInfo[];
  duration_s: number;
  offline: boolean;
  /** which of `files` (or of its tracks' files) aren't there; absent when all are */
  missing?: string[];
  /** the first missing file's drive, or its top folder, isn't there either; absent when it is */
  drive_away?: boolean;
  proxy_path: string | null;
  warnings: string[];
  /** User-confirmed colour profile; null when the detected one stands. */
  color_override: ColorProfile | null;
  /** 360 footage: where it looks (absent: straight ahead) */
  view?: SphereView | null;
  /** another angle's: the first one's recording, whose files, preview and place on the music it has */
  angle_of?: string;
  /** what its picture was to the cuts before the angle was aimed again: the engine's own */
  picture_was?: number;
  people_was?: string;
  /** room sound: the first of the two channels it uses (0 when absent), and how much its sound was turned up */
  audio_pair?: number;
  audio_gain_db?: number;
  /** room sound: the files of one take side by side (a recorder's mics, inputs and mix); absent for a plain file */
  tracks?: RoomTrack[];
  /** the user chose which tracks are on (otherwise the engine does) */
  tracks_set?: boolean;
}

/** One track of a recorder's take (engine RoomTrack): on or off in the room sound. */
export interface RoomTrack {
  /** as in its file name: "Mic", "Tr1_2", "TrLR" */
  name: string;
  label: string;
  files: string[];
  media: MediaInfo[];
  on: boolean;
  /** it is the music, not the room (heard against the master); absent when it isn't, or not known yet */
  music?: boolean;
  silent?: boolean;
}

/** Channels of a recorder's file that can be the room sound: "Mics 1–2", "Stereo mix". */
export interface ChannelChoice {
  first: number;
  count: number;
  label: string;
}
/** The room, recorded by its own recorder (engine RoomSound). */
export interface RoomSound {
  id: string;
  label: string;
  recordings: Recording[];
  /** metres from the speakers (0–80): it plays that much later */
  mic_distance_m?: number;
  /** what there is to choose from; empty with two channels or fewer */
  channels: ChannelChoice[];
}
/** POST …/sounds: the first sound of a project without music is its music, the others are room sounds. */
export interface AddedSounds {
  project: Project;
  music: boolean;
  rooms: string[];
  unreadable: string[];
  /** the recordings it made, when that is all it did: what an undo takes out ([]: it can't be taken back) */
  added: string[];
}

/** A camera, a room sound or a recording taken out of the project, with all the project knew about it (api/removed.py).
 * The app reads none of it: it goes back to `putBack` as it came. */
export type Removed = { recs: string[]; at: number; row_too?: boolean; camera?: Camera | null; room?: RoomSound | null } & Record<string, unknown>;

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
  /** how much of all Motion this camera's cuts take, %; over `zoom` when set (PATCH `zoom` clears it) */
  motion_pct?: number | null;
  /** metres from the speakers (0–200): the export moves its picture back by distance / 343 s */
  mic_distance_m?: number;
  /** in the full set's automatic edit: null/absent = by its shape (portrait or odd-shaped left out) */
  full_set?: boolean | null;
  /** where this angle of a 360 camera looks; its recordings each have it too */
  view?: SphereView;
  /** it turns with the DJ */
  follow?: boolean;
  /** another angle of this 360 camera: a camera of its own, cut out of the same files */
  angle_of?: string;
  /** what the 360 camera itself is called, once its first angle has a name of its own */
  source?: string;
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
  | "music_not_heard"
  | "overlaps_recording"
  | "clock_disagrees"
  | "no_audio"
  | "placed_by_clock"
  | "lined_up_closer"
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
  /** How closely it was lined up; the engine brings older ones up to date by itself (engine boothsync/api/tighten.py). */
  sync_version?: number;
  /** the status before an overlap was flagged; it comes back when the overlap clears */
  pre_overlap_status?: SyncStatus | null;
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
  /** The project's own folder, or some of its footage or music, can't be read. */
  offline: boolean;
  /** Where the first missing file was: the drive to connect. */
  offline_folder?: string | null;
  /** null when the project folder is offline and could not be read. */
  sync_summary: SyncSummary | null;
  /** What the Projects home shows (engine boothsync.home); null when the project can't be read. */
  home?: ProjectHome | null;
  /** A whole event: its sets, and the project of each, so the Projects home shows them as one. */
  event?: EventSets | null;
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
  /** the steps that are done, as the app bar marks them */
  steps?: string[];
  /** changes when the picture does; null without footage to show */
  thumb_key: string | null;
}

/** GET /steps: the done steps by the engine's own rules (boothsync.api.steps), for screens that don't load the Timeline. */
export interface StepsView {
  done: string[];
  /** drops waiting for a yes or no; null without a song map */
  drops_todo: number | null;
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
  /** the music's drive isn't there; absent when it is, and the file itself is gone */
  master_drive_away?: boolean;
  cameras: Camera[];
  /** absent when there is none */
  room_sounds?: RoomSound[];
  /** keyed by recording id */
  sync: Record<string, SyncResult>;
  settings: ProjectSettings;
  /** The song map edits on the current master (engine AnalysisOverrides; absent in older payloads). */
  analysis_overrides?: OverridesSnapshot;
  /** What was played, in order: sets the song count and names the songs (engine boothsync/tracklist.py). */
  tracklist?: Tracklist | null;
  /** warnings the user said are fine, by key (lib/checks.ts); absent when there are none */
  checked?: string[];
  /** it is a whole event, not a set */
  event?: EventSets;
  /** it is a set made from an event */
  from_event?: FromEvent;
  /** the user said its long music is one set */
  one_set?: boolean;
}

/** One DJ's set in an event. Times are seconds of the event's music (engine EventSet). */
export interface EventSet {
  id: string;
  name: string;
  start: number;
  end: number;
  /** cameras the user turned on or off; the others follow how much they filmed */
  cameras: Record<string, boolean>;
  project_id: string | null;
  /** where that project was made */
  folder: string | null;
}

/** Engine Event (the browser has an Event of its own). */
export interface EventSets {
  sets: EventSet[];
}

/** A set as the Sets step shows it (engine api/event.py event_view). */
export interface EventSetView extends EventSet {
  /** removed: its project was taken off the list */
  state: "none" | "making" | "made" | "removed" | "failed";
  /** the cameras it gets */
  on: string[];
  not_ready: string | null;
  filmed_s: Record<string, number>;
  /** while it is being made */
  progress: number | null;
  /** why it couldn't be made */
  error: string | null;
  error_code: JobErrorCode | null;
}

export interface EventView {
  sets: EventSetView[];
}

/** One set as it is sent to be saved. */
export type EventSetIn = Pick<EventSet, "id" | "name" | "start" | "end" | "cameras">;

/** `copy_ok`: the previews may be copied; `sure`: cameras that need a look may come along as they are. */
export interface MakeSetsBody {
  copy_ok?: boolean;
  sure?: boolean;
}

/** What one set can give the other sets of its event (boothsync/carry.py). */
export type CarryGroup = "color" | "cuts" | "motion" | "sound" | "export" | "cameras";

export interface CarrySet {
  id: string;
  name: string;
  /** its place in the night, from 0 */
  order: number;
  /** its folder can't be reached */
  offline: boolean;
  has_cuts: boolean;
  /** it was saved as a video or for an editor */
  exported: boolean;
  thumb_key: string | null;
}

export interface CarryView {
  /** the other sets of its event */
  sets: CarrySet[];
  /** whose settings it was given last, while that can be taken back */
  undo: { from_name: string } | null;
}

export interface CarryResult {
  done: { id: string; name: string; /** it had cuts and its cut settings changed: they are as they were */ kept_cuts: boolean }[];
  failed: { id: string; name: string; detail: string }[];
}

export interface FromEvent {
  event_id: string;
  event_name: string;
  set_id: string;
  /** its place in the night, from 0 */
  order: number;
  /** where the set starts (its 0:00) and ends in the project's own music (s) */
  zero_s: number;
  end_s: number;
  /** where the project's music starts on the event's (s); null: it is other music */
  from_s: number | null;
  /** recording id -> the place it came with (offset, nudge, drift) */
  placed: Record<string, [number, number, number]>;
  /** where the set is in the music cut for it, while other music is in its place */
  cut?: { path: string; zero_s: number; end_s: number; from_s: number | null } | null;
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
  /** from its own file: the stretch it is heard in at all, its drops and its sung stretches there (master s) */
  heard?: [number, number] | null;
  drops?: number[];
  /** where its low end comes back after a shorter breakdown: a drop only where the set itself has one too */
  drop_hints?: number[];
  sung?: [number, number][];
  /** its own vocals were looked for, and `sung` read from them */
  vocals_checked?: boolean;
}

/** What to paste into one AI app (engine: ai/launcher.py). */
export interface AiApp {
  id: string;
  name: string;
  /** a command for Terminal, or text for a settings file */
  how: "terminal" | "file";
  text: string;
  where: string;
  then: string;
}

/** Settings, Connect an AI (engine: api/ai.py). */
export interface AiConnection {
  on: boolean;
  /** null while it is off */
  key: string | null;
  apps: AiApp[];
  /** when an AI last asked for something since BoothSync opened, in seconds; null: not yet */
  used_at: number | null;
}

/** One change an AI made to a project, kept until BoothSync closes. */
export interface AiStep {
  n: number;
  label: string;
  undone: boolean;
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

export type JobKind = "split" | "join" | "probe" | "proxy" | "sync" | "import" | "place" | "analyze" | "video" | "people" | "follow" | "tracks" | "render" | "history" | "library" | "lookup" | "light";
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

/** Why a job failed, when that is known. "restarted" is this window's own (lib/useProject): the engine came back without the job. */
export type JobErrorCode =
  | "file_missing" | "disk_full" | "no_access" | "cut_short" | "unreadable" | "ffmpeg_failed" | "no_ffmpeg" | "no_memory"
  | "no_music" | "no_media" | "no_preview" | "download_failed" | "model_missing" | "said" | "closing" | "restarted";

export interface Job {
  id: string;
  kind: JobKind;
  project_id: string;
  target: string | null;
  /** What it works on, in words, when `target` alone doesn't say (a clip's name). */
  label?: string | null;
  status: JobStatus;
  progress: number;
  message: string;
  /** The raw text of a failure, for a Details line. */
  error: string | null;
  error_code?: JobErrorCode | null;
  /** When it was asked for, began and ended (epoch seconds), and how many seconds of footage or music it goes through: what the time left is worked out from (lib/timeLeft). */
  created_at?: number | null;
  started_at?: number | null;
  ended_at?: number | null;
  work_s?: number | null;
  /** How heavy each of those seconds is (a 5.3K picture against a 4K one); 1 when not given. */
  weight?: number;
  /** The kinds of job it starts for the same recording when it is done. */
  then?: JobKind[];
  /** The export it saves, for a video in the queue (ExportItem). */
  export?: string | null;
  /** It was added to the queue, not saved right away. */
  later?: boolean;
  /** The engine can run it again (retryJob). */
  retryable?: boolean;
}

/** A video in the queue (engine api/export_queue.py): saved from a copy of its project as it was when added. */
export interface ExportItem {
  id: string;
  project_id: string;
  project_name: string;
  clip_id: string | null;
  /** The ones asked for in one go on Export have the same word here. */
  batch?: string | null;
  /** A clip's name; null for the full set. */
  label: string | null;
  /** The preset's name, when nothing in it was changed. */
  preset: string | null;
  made: { w?: number; h?: number; codec?: "h264" | "hevc" | "prores" };
  dest: string;
  file: string;
  bytes: number;
  status: "waiting" | "running" | "done" | "failed";
  error: string | null;
  error_code: JobErrorCode | null;
  path: string | null;
  /** What to know about the saved file (it came out bigger than planned). */
  notes?: string[];
  /** null while the line waits for Continue, and once it is over. */
  job: Job | null;
}

/** Several videos put in line at once (POST /export/render/batch). */
export interface ExportBatch {
  batch: string;
  ids: string[];
}

export interface ExportQueue {
  /** Left from before a restart: they wait for Continue. */
  paused: boolean;
  items: ExportItem[];
}

export type PickKind = "files" | "folder" | "audio" | "sounds" | "tracks" | "history" | "locate" | "colour" | "looks" | "image";

/** A missing file that is where the user pointed (engine api/locate.py). `rec_id` null: the music. */
export interface LocateFound {
  rec_id: string | null;
  was: string;
  now: string;
}

/** A missing file that isn't, and why. */
export interface LocateLeft {
  rec_id: string | null;
  /** its name */
  file: string;
  why: "not_there" | "different" | "two_fit" | "in_use" | "beside";
  /** in_use: the camera (or room sound) that has the file; null: the music */
  by?: string | null;
  /** different: how long the file there is, and how long the missing one was, seconds */
  length_s?: number | null;
  was_s?: number | null;
}

export interface LocateAnswer {
  project: Project;
  found: LocateFound[];
  left: LocateLeft[];
}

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
  /** the name of the 360 camera an angle belongs to */
  source?: string;
  role?: Role;
  motion?: Motion;
  /** null = back to the mount's own */
  zoom?: CameraZoom | null;
  /** 0..100, over `zoom`; sending `zoom` clears it, null leaves `zoom` (or the mount) to say */
  motion_pct?: number | null;
  /** "Use in the full set" for a portrait or odd-shaped camera */
  full_set?: boolean | null;
}

/** Where a recording goes: a camera, or one of its own. `camera` (without recordings) makes that very camera, for an undo. */
export interface MoveTo {
  camera_id?: string;
  camera?: Camera;
  /** its place among the camera's recordings; without it, by filming time */
  at?: number;
  /** the made camera's place among the cameras */
  camera_at?: number;
}

/** Events pushed over /ws. */
export type EngineEvent =
  | { type: "job"; job: Job }
  | { type: "project_changed"; project_id: string }
  /** The videos in line changed: one was added, began, ended or moved. */
  | { type: "exports" }
  /** A connected AI changed something, or its change was taken back or made again (engine: ai/steps.py). */
  | ({ type: "ai_step"; project_id: string } & AiStep)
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
  /** how hard it plays (kick, bass and loudness) */
  energy?: "high" | "mid" | "low" | null;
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
  /** section edits: {op: "move_edge" | "split" | "delete" | "set_kind", t, to?, kind?, on?}; `on`: which sections it was made on */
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
  /** trustworthy kicks where the beat is unsure (master s): a cut may land on one; null: made before they were kept */
  kick_cuts?: number[] | null;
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
  /** one of an event's sets: where its clock starts (s); null for a project of its own */
  zero_s?: number | null;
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
  /** the shot plan new projects start on */
  plan: ShotPlan;
  /** with Energy and the shot plan, the Look new projects start with */
  hero_drops: boolean;
  strobe: boolean;
  pace_from_energy: boolean;
  role_rules: boolean;
  effects: EffectSettings;
  /** where every project's exports are saved; null: each project's own folder */
  export_folder?: string | null;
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
  /** the frame picked as its poster (master s); absent: the app picks one */
  poster_t?: number | null;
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
  /** `seconds`: as long as that allows in whole bars (15 to 60), in place of the length the music gives */
  | { op: "add_drop"; t: number; seconds?: number }
  | { op: "add_span"; start: number; end: number; name?: string | null }
  | { op: "rename"; id: string; name: string | null }
  | { op: "remove"; id: string }
  /** 0 to 4 s in steps of 0.5 */
  | { op: "set_fade_out"; id: string; seconds: number }
  /** master s inside the clip; null: back to the app's own pick */
  | { op: "set_poster"; id: string; t: number | null }
  /** a clip for each visible drop without one; `added` is then the list of new ids */
  | { op: "add_every_drop"; seconds?: number }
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
  poster_t?: number | null;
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

/** POST /clips/length (engine: api/clips.py `set_length`). */
export interface ClipsLengthResult {
  clips: Clip[];
  changed: string[];
  /** the clips left as they were, and why, in the engine's own sentence */
  refused: { id: string; detail: string }[];
  /** where the changed clips were: send it back as `spans` to undo */
  before: { id: string; start: number; end: number }[];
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
  /** this cut's own colour (the Colour step); absent = none */
  grade?: Grade;
  /** what `grade` has become at its end; absent = the same all through */
  grade_to?: Grade;
  look?: ColourLook;
  /** this cut's own vertical framing (set_framing, a clip's edit); null = the camera's. Absent on older edits. */
  framing?: Framing | null;
  /** a 360 camera's cut that is aimed its own way (set_aim); absent = as its angle does */
  aim?: Aim | null;
  /** the zoom direction a locked cut (or one with its own Motion) keeps across re-cuts; null otherwise */
  zoom_dir?: "in" | "out" | null;
  /** held_frame: seconds into recording_id of the still frame shown (no camera has picture here); null otherwise */
  hold?: number | null;
  /** another camera steps in here for one without picture */
  stand_in?: boolean;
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
  /** which camera roles each kind of section favours (engine edit/plans.py); "even" = the mix alone. */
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
  /** the ranges re-cut since the edit was made, each with its own seed */
  rerolls?: { start: number; end: number; seed: number }[];
  inputs_hash: string;
  /** what its Motion was placed from */
  effects_hash?: string;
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
  /** the 360 cut at t is aimed its own way (null: as its angle does); it is locked. `all`: so is every cut of that angle in the edit */
  | { op: "set_aim"; t: number; aim: Aim | null; all?: boolean }
  /** undo / redo: put this edit's shots, settings and seed back */
  | { op: "restore"; edit: Edit };

// ---- Vertical framing (GET/PATCH /api/projects/:id/framing, people) ----

/** engine/src/boothsync/project/models.py DjPick: "this is the DJ", clicked at t (recording time) at x, y of the picture */
export interface DjPick {
  rec_id: string;
  t: number;
  x: number;
  y?: number | null;
}

/** engine/src/boothsync/project/models.py Framing: where the 9:16 window sits across a landscape picture */
export interface Framing {
  mode: "fixed" | "follow";
  /** the window's centre across the picture, 0 = left edge, 1 = right edge */
  x: number;
  /** a camera's framing: who the DJ is, where the user said so (absent: the app decides) */
  dj?: DjPick[];
}

/** whether a camera's footage has been looked through for people (Follow the DJ needs it) */
export type PeopleState = "none" | "running" | "done" | "failed";

export interface FramingState {
  /** camera id -> its framing for every clip */
  framing: Record<string, Framing>;
  people: Record<string, PeopleState>;
  /** the size a clip's cuts are framed for: 1080 x 1920, or another shape's; a wide one shows all of the picture */
  frame?: [number, number];
}

/** GET /export/framing: what a set in another shape shows of each camera, a moment of it in every song. */
export interface FramingCheck {
  width: number;
  height: number;
  cameras: FramingCheckCamera[];
}
export interface FramingCheckCamera {
  id: string;
  label: string;
  framing: Framing;
  people: PeopleState;
  moments: FramingMoment[];
}
export interface FramingMoment {
  /** seconds into the video */
  t: number;
  song: string;
  rec_id: string;
  src_w: number;
  src_h: number;
  /** the window's middle across the picture, and half its width (0..1) */
  x: number;
  half: number;
  /** this cut has a framing of its own */
  own: boolean;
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
  /** centre down the picture, 0..1 (null in older looks) */
  y?: number | null;
  /** their head's centre, where it was found */
  fx?: number | null;
  fy?: number | null;
}

/** engine/src/boothsync/edit/dj_track.py Seen: the DJ in one sample: head x, head y, then their box's centre x, y, width, height */
export type DjSeen = [number, number, number, number, number, number];

/** GET /people/{rec_id}: `samples[i]` are the people seen `lag` seconds after i / rate of the recording, `track[i]` the DJ at i / rate */
export interface PeopleSamples {
  rate: number;
  lag: number;
  samples: PeopleBox[][];
  track: (DjSeen | null)[];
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
  /** dB under the music when crowd_level is "custom" (-30 to 0) */
  crowd_custom_db: number;
  picture_fade_s: number;
  room_fade_s: number;
  crossfade_s: number;
  /** the last Premiere file, MP4 and Resolve or Final Cut file; the views say what became of them (last_*) */
  last_export?: LastExport | null;
  last_video?: LastExport | null;
  last_editor?: LastExport | null;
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
  /** what holds lead_max / tail_max: the room sound's name when it starts later (stops earlier) than the picture; null: the cameras do */
  lead_room?: string | null;
  tail_room?: string | null;
}

/** A room recording or a camera that can be the room sound; the room's own recordings come first. */
export interface RoomCamera {
  kind?: "camera" | "room";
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
  /** left out at 0; Premiere's file doesn't carry it, the MP4 and the colour files do */
  contrast?: number;
}

export interface ColourCamera {
  camera_id: string;
  status: "reference" | "matched" | "unchanged" | "too_little";
  /** the camera's line in words ("Cooler, a little brighter") */
  line: string;
  lumetri: Lumetri | null;
}

/** Matched camera colour: the switch, the reference (chosen or the default) and, only when on, each camera. */
export interface ColourView {
  on: boolean;
  reference_id: string | null;
  cameras: ColourCamera[];
  /** how far each camera moves to the reference (%) */
  strength?: number;
}

/** The crowd sound every clip gets; no camera = the full set's room camera. */
export interface ClipCrowd {
  camera_id: string | null;
  level: CrowdLevel;
  /** dB under the music when level is "custom" (-30 to 0) */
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
  /** `parts`: every file of the music, in order, when its recorder cut it into several */
  master: { path: string; duration_s: number; parts?: string[] } | null;
  cameras: { label: string; device: string; files: string[]; clips: number; duration_s: number; include: boolean }[];
  tracks: string[];
  /** long sound files beside the music: the room, recorded. One per take, however many files its recorder wrote */
  rooms?: { label: string; files: string[]; duration_s: number }[];
  left_out: { long_audio: number; unreadable: number; over_limit: number };
  /** files of a kind BoothSync can't read, each a sentence with what to do; counted in left_out.unreadable */
  refused?: string[];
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
export type MotionStyle = "aim" | "pan" | "snap" | "pulse" | "whip" | "flash" | "shake" | "light" | "split";

/** A section type, or "other" (time outside every section). */
export type ZoomKind = PartKind | "other";

/** Motion's numbers at one level (engine MotionParams). Left out: the next level down decides, then the older
 *  switches of EffectSettings. Ranges, steps and labels: GET /api/motion `fields`. */
export interface MotionParams {
  /** zoom % per section type, 0..30 step 0.5; wins over `zoom_pct` where it has the type */
  zoom?: Partial<Record<ZoomKind, number>>;
  /** one zoom % for all this level covers, 0..30 step 0.5 */
  zoom_pct?: number;
  direction?: "music" | "in" | "out" | "alternate";
  ease?: "linear" | "ease_in" | "ease_out" | "ease_in_out" | "snap";
  /** tighter on a drop's hit: %, 0..30 step 0.5, easing back over `punch_beats` (0.25..4 step 0.25) */
  punch_pct?: number;
  punch_beats?: number;
  /** a bump on the beat: %, 0..10 step 0.5, on every beat, second beat or bar, in these section types */
  pulse_pct?: number;
  pulse_every?: 1 | 2 | 4;
  pulse_kinds?: PartKind[];
  /** handheld: 0..100, and its speed 0.2..4 Hz step 0.1 */
  shake?: number;
  shake_speed?: number;
  /** wide shots drift: % of the picture's width a second, 0..5 step 0.1 */
  pan_pct?: number;
  aim?: "dj" | "centre";
  drop_in?: "cut" | "flash" | "whip";
  /** seconds, 0.05..1 step 0.05 */
  drop_in_s?: number;
  light?: "off" | "flash" | "strobe";
  light_pct?: number;
  /** 0.5..8 step 0.5 */
  light_beats?: number;
  /** colour split on a drop's hit, 0..100; only the MP4 draws it */
  split_pct?: number;
}

export interface EffectSetting {
  params?: MotionParams;
  /** only `params` is this level's own; the zoom comes from the next level down */
  inherit_zoom?: boolean;
}

/** One preset (GET /api/motion): `setting` is whole, and fits any level. */
export interface MotionPreset {
  id: string;
  name: string;
  detail: string;
  builtin: boolean;
  setting: EffectSetting;
}

export interface MotionField {
  key: Exclude<keyof MotionParams, "zoom">;
  label: string;
  type: "number" | "choice" | "choices";
  default: number | string | string[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: number | string; label: string }[];
  /** the number (or choice) this one does nothing without */
  needs?: keyof MotionParams;
  /** the per section type form of this number, and its types */
  per_kind?: "zoom";
  kinds?: ZoomKind[];
  mp4_only: boolean;
}

/** GET /api/motion */
export interface MotionCatalogue {
  fields: MotionField[];
  presets: MotionPreset[];
}

/** What Motion draws that only the MP4 has. */
export interface NotCarried {
  effect: "split";
  name: string;
  count: number;
}

/** The edit view's `motion`: what the settings come to. */
export interface MotionInfo {
  /** "custom" when the whole set's Motion is none of the presets */
  preset: { id: string; name: string };
  /** every number of the whole set's Motion, wherever it comes from (`zoom` has every type) */
  numbers: Required<Omit<MotionParams, "zoom" | "zoom_pct">> & { zoom: Record<ZoomKind, number> };
  /** how many settings of their own there are below the whole set */
  overrides: { kinds: number; sections: number; songs: number; cuts: number };
  /** sharp_zoom_pct: the most a camera zooms before it is enlarged past its own pixels; null: size not known */
  cameras: { id: string; motion_pct: number; sharp_zoom_pct: number | null }[];
  not_carried: NotCarried[];
}

/** One key of a Motion event's path: straight lines through these. x, y: the window's centre as a fraction of the picture (0.5 = the middle). */
export interface MotionKey {
  /** master seconds */
  t: number;
  scale: number;
  x: number;
  y: number;
}

export interface ShotEffect {
  /** null: a plain zoom about the middle. "flash" and "light": a white flash (no scale; `amount` is its peak, 0..1). "split": the colour split, MP4 only */
  style?: MotionStyle | null;
  /** the event's path when it is more than one straight zoom about the middle; absent on older edits */
  keys?: MotionKey[] | null;
  /** the export's own (its keys are one unbroken line) */
  joined?: boolean;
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
  /** never zoom a camera past its own pixels (default on; absent: on) */
  keep_sharp?: boolean;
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

export interface ExportSettings {
  crowd_remove_pa: boolean;
  crowd_pa_method: PaMethod;
  crowd_ride: boolean;
  loudness: LoudnessMode;
  /** LUFS, −30 to −6, used when loudness is "custom" */
  loudness_custom_lufs: number;
  song_sequences: boolean;
  multicam_sequence: boolean;
  posters: boolean;
  /** the editors' files point at ProRes files that have their colour already */
  graded_clips: boolean;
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
  /** the picked poster saved beside it */
  poster?: string | null;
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
  /** rekordbox's phrases of it, where they fall in the set: [start, end, rekordbox's word]; mood null: it has none; null: not looked for */
  rekordbox?: { mood: "high" | "mid" | "low" | null; phrases: [number, number, string][] } | null;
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
  /** track files given that play nowhere in the set (artist, title and file): not songs, so not in `tracks` */
  not_found?: Track[];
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

/** One song of the last online lookup (engine acoustid.identify_songs). */
export interface LookupResult {
  song_id: string;
  start: number;
  end: number;
  found: { artist: string | null; title: string; score: number; id: string | null } | null;
  /** why this song couldn't be looked up; absent when it was */
  error?: string;
}

/** GET /api/music/settings (the AcoustID key only as `acoustid_key_set`). */
export interface MusicSettingsView {
  learn_from_answers: boolean;
  library_folder: string | null;
  acoustid_key_set: boolean;
  learning: MusicLearning;
  library: { folder: string | null; indexed: number; failed: number };
  lookup: LookupAvailability;
  /** sections from the user's own rekordbox where it knows the song (off until they turn it on) */
  rekordbox_phrases?: boolean;
  /** rekordbox's files are on this Mac */
  rekordbox_found?: boolean;
}

export interface MusicSettingsPatch {
  learn_from_answers?: boolean;
  rekordbox_phrases?: boolean;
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
  /** the full set's last saved MP4, and whether nothing in it changed since */
  last_video: LastExport | null;
  video_done: boolean;
  /** the full set's last Resolve / Final Cut file, the same way */
  last_editor: LastExport | null;
  editor_done: boolean;
}

export interface ColourView {
  /** nobody picked `reference_id`: it is the automatic one */
  reference_auto?: boolean;
  /** the cameras look clearly different while Match colour is off; null while they are compared (`project_changed` follows when they do) */
  suggest?: boolean | null;
}

// ---- Motion's numbers, presets and what the exports carry (engine api/edit_service.py `_motion_info`, api/export.py) ----

export interface EditView {
  /** what the Motion settings come to */
  motion?: MotionInfo;
}

export interface ExportView {
  /** Motion the editors' files can't carry (the MP4 has it) */
  not_carried?: NotCarried[];
}

export interface ExportResult {
  not_carried?: NotCarried[];
}

export interface ClipsExportResult {
  not_carried?: NotCarried[];
}

// ---- Colour: how each camera was filmed and the look over the set (engine api/colour.py, camera_colour.py, looks.py) ----

/** the names of the tables a recording is drawn with, over its preview and over its own files; null = none */
export interface LiveTags {
  preview: string | null;
  original: string | null;
}

export interface FlatColour {
  camera_id: string;
  color: string;
  /** the first moment it does, on the set's timeline */
  t: number;
}

export interface CameraColour {
  camera_id: string;
  /** what was picked; null = Auto */
  choice: ColorProfile | null;
  /** what the camera is treated as */
  profile: ColorProfile;
  /** what its file says */
  auto: ColorProfile;
  /** the log curve's name ("GP-Log"); null when it isn't log */
  name: string | null;
  /** converted with a curve its maker hasn't published */
  approximate: boolean;
  /** converted with the maker's own file */
  own_file: boolean;
  /** converted with BoothSync's own maths, looked at on real clips */
  tested?: boolean;
  /** the user's file cuts off strong colored light that BoothSync's own conversion keeps */
  file_clips?: boolean;
  /** the likely answer when a clip's file doesn't say how it was filmed, for the user to check; null = settled */
  ask?: ColorProfile | null;
  /** a log curve or wide colour its file names that this project doesn't use yet (added before BoothSync read it) */
  found: ColorProfile | null;
  /** its preview was made with other colour */
  stale: boolean;
  /** recording id -> the name of the colour (conversion, match, grade and look together) still to draw over its preview, and over its own files; null = none.
   *  `before`: the same with the conversion alone, as filmed */
  live?: Record<string, LiveTags & { before?: LiveTags }>;
}

export interface LogProfileInfo {
  id: LogProfileId;
  name: string;
  approximate: boolean;
  /** the name of the user's own colour file for it */
  own_file: string | null;
  /** whose cameras film in it; null: nobody knows whose */
  maker: string | null;
  /** looked at on a real clip, not only on paper */
  tested: boolean;
}

export type LookName = "natural" | "warm" | "cool" | "punchy" | "mono";

/** A look's numbers: lib/colour.ts draws them as boothsync/looks.py does. */
export interface LookInfo {
  name: LookName;
  label: string;
  saturation: number;
  bend: [number, number, number];
  contrast: number;
}

export interface ColourLook {
  /** "file": the user's own colour file */
  name: LookName | "file";
  /** 0 to 100 */
  strength: number;
  /** the colour file's id, with the name "file" */
  file?: string | null;
}

// ---- the grade (engine project/grading.py): moves from "as it is", so a new one changes nothing ----

export interface GradeWheel {
  /** how far the dot is from the middle, 1 at the edge; right is red, and hue goes round against the clock */
  x: number;
  y: number;
  level: number;
}
/** A colour picked out of the picture and moved. */
export interface OneColour {
  /** degrees */
  hue: number;
  shade: number;
  saturation: number;
  brightness: number;
  range: number;
}
export type GradeTool = "light" | "wheels" | "curves" | "colours" | "areas" | "detail";
export type WheelName = "shadows" | "midtones" | "highlights" | "everything";
export type CurveName = "light" | "red" | "green" | "blue";
/** Drawn over every hue: how each is moved. */
export type HueCurveName = "shade" | "saturation" | "brightness";
export type ColourName = "red" | "skin" | "yellow" | "green" | "blue" | "purple" | "picked";
export interface GradeLight {
  /** stops, -3 to 3 */
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  /** 0 to 200, 100 as it is */
  saturation: number;
  vibrance: number;
}
export type AreaShape = "oval" | "rectangle" | "gradient";
/** A part of the camera's picture with light of its own (engine: boothsync.areas). Places and sizes are shares of the picture. */
export interface Area extends GradeLight {
  shape: AreaShape;
  /** its middle */
  x: number;
  y: number;
  w: number;
  h: number;
  /** degrees, with the clock */
  angle: number;
  /** 0 to 100 */
  soft: number;
  /** everything but the shape */
  outside: boolean;
  /** where the DJ's head was with the area here: it goes as far as they do. Absent or null: it stays */
  follow?: [number, number] | null;
}
/** Drawn on the finished picture (engine: boothsync.detail). Sharpen -100 to 100, the rest 0 to 100. */
export interface GradeDetail {
  sharpen: number;
  noise: number;
  grain: number;
  fade: number;
  vignette: number;
}
export interface Grade extends GradeLight {
  wheels: Partial<Record<WheelName, GradeWheel>>;
  /** points [from, to] in the picture's own values; none = a straight line */
  curves: Partial<Record<CurveName, [number, number][]>>;
  /** points [hue, move], both 0 to 1: round the hues and back to the first, 0.5 leaves a colour as it is */
  hues: Partial<Record<HueCurveName, [number, number][]>>;
  colours: Partial<Record<ColourName, OneColour>>;
  areas: Area[];
  detail: GradeDetail;
  /** tools switched off to compare: kept, and drawn nowhere */
  off: GradeTool[];
}
export interface ColourFile {
  id: string;
  name: string;
  /** what it expects to be given: a log curve, or null for normal colour */
  made_for: LogProfileId | null;
  /** that was certain, or the user said so */
  sure: boolean;
  /** the project's copy is gone */
  missing: boolean;
}
/** A table's key for a recording's preview and for its own files; null when nothing changes it. */
export interface ColourTables {
  preview: string | null;
  original: string | null;
}
/** The level something is done on: a camera, the section or the cut of the set a time is in; none of them: the whole set. */
export interface ColourLevel {
  camera_id?: string | null;
  section_t?: number;
  cut_t?: number;
  /** what the cut's grade has become at its end */
  end?: true;
}
/** A section's own colour. `recs`: every recording's table inside it. */
export interface GradedSection {
  t: number;
  start: number;
  end: number;
  grade: Grade;
  look: ColourLook | null;
  recs: Record<string, ColourTables>;
}
/** A cut's own colour. `recs`: the tables of what it shows, its section's colour in them; `to`: those at its end, when it changes on the way. */
export interface GradedCut {
  start: number;
  end: number;
  locked: boolean;
  grade: Grade;
  /** absent: one colour all through */
  grade_to?: Grade;
  look: ColourLook | null;
  recs: Record<string, ColourTables & { to?: ColourTables }>;
}
/** The room's light from `start` on, until `end` (null: the last one). */
export interface LightSpan {
  start: number;
  end: number | null;
  /** what it adds to each camera's own settings */
  cameras: Record<string, Grade>;
}
export interface ProjectGrade {
  all: Grade;
  cameras: Record<string, Grade>;
  /** a camera's own look, over the set's */
  looks: Record<string, ColourLook>;
  /** only those with a colour of their own */
  sections?: GradedSection[];
  cuts?: GradedCut[];
  /** where the room's light changes for good; none: it is the same all through */
  lights?: LightSpan[];
  /** the lights and the sections where they cross, in place of `sections` for the pictures; none without `lights` */
  spans?: { start: number; end: number; recs: Record<string, ColourTables> }[];
  /** cameras whose Light was put back to nothing: the lights add nothing to them */
  unlit?: string[];
}
/** What a grade put back brings with it, for undo: a cut's lock; whether the room's lights add to a camera. */
export interface GradeBack {
  locked?: boolean;
  lights?: boolean;
}
/** POST /colour/files: the view, what was added, and what couldn't be. */
export interface AddedColourFiles extends ColourSettings {
  added: string[];
  failed: { name: string; why: string }[];
}
/** POST /colour/file: `replaced` is the id of the user's file this change took the place of, for an undo; null = there was none. */
export interface OwnFileChanged extends ColourSettings {
  replaced: string | null;
}
/** POST /colour/draft: a level's grade that isn't saved, on the recording on screen. */
export interface GradeDraft extends ColourLevel {
  rec_id: string;
  of: "preview" | "original";
  /** where the playhead is: the section and the cut there are drawn too */
  t?: number;
  grade: Grade;
  /** show nothing but this colour */
  only?: OneColour | null;
  /** the level's look, while its strength is moved */
  look?: ColourLook | null;
}

export interface ColourSettings {
  cameras: CameraColour[];
  profiles: LogProfileInfo[];
  looks: LookInfo[];
  look: ColourLook;
  /** with Match colour on: per camera, where evenly spaced red, green and blue values go */
  match: { on: boolean; curves: Record<string, [number[], number[], number[]]> };
  /** absent from an engine from before the Colour step */
  grade?: ProjectGrade;
  files?: ColourFile[];
  /** Auto grade: whether this version has it, and what it did last */
  auto?: { available: boolean; done: AutoDone | null };
}

/** A grade kept in the app under a name, for any project. look null: the picture's look is left as it is. */
export interface GradePreset {
  id: string;
  name: string;
  grade: Grade;
  look: ColourLook | null;
  file: Omit<ColourFile, "missing"> | null;
}

/** leads: the others match this one. light_only: brightness, its colours couldn't be trusted. alone: nothing to match it to. */
export type AutoCameraState = "leads" | "matched" | "light_only" | "alone" | "needs_look";

export interface AutoDone {
  reference_id: string | null;
  /** the user picked the reference */
  chosen: boolean;
  /** `kept`: controls changed by hand since. `held_dark`: 8-bit log, its darks lifted as far as they go */
  cameras: { camera_id: string; state: AutoCameraState; kept: number; held_dark: boolean }[];
}

/** What Auto grade changes in a project, for undo and redo: sent back as it came. */
export type AutoState = Record<"cameras" | "auto" | "match" | "lights", unknown>;

/** POST and DELETE /colour/auto */
export interface AutoGraded extends ColourSettings {
  before: AutoState;
  after: AutoState;
}

/** What the full set's MP4 will come to; size and time are estimates. */
export interface Mp4Info {
  width: number;
  height: number;
  /** the short side of the project's own frame */
  project_height: number;
  seconds: number;
  bytes: number;
  render_s: number;
}

/** The graded clips an editors' file still needs (graded_clips on); size and time are estimates. */
export interface GradedInfo {
  clips: number;
  /** only for the 360 angles: an editor can't aim in a 360 file, so each cut of one is a flat file */
  flat?: boolean;
  /** of those, how many can't be made: their camera's files aren't there */
  away: number;
  seconds: number;
  bytes: number;
  render_s: number;
}

export interface ExportView {
  mp4?: Mp4Info | null;
  /** null while graded clips are off */
  graded?: GradedInfo | null;
}

export interface ExportFiles {
  /** colour files for the editor: one per log camera, one for the look */
  colour?: string[];
}

export interface FcpxmlResult {
  colour_files?: string[];
}

// ---- Cuts' Looks (engine edit/looks.py, api/looks.py) ----

/** What a Look sets: the whole set's cut settings that mean the same on any project. */
export interface LookSettings {
  energy: EditSettings["energy"];
  plan: ShotPlan;
  hero_drops: boolean;
  strobe: boolean;
  pace_from_energy: boolean;
  role_rules: boolean;
}

/** One Look (GET /api/looks): the app's own four first, then the user's. */
export interface SavedLook {
  id: string;
  name: string;
  builtin: boolean;
  settings: LookSettings;
}

/** POST …/edit/preview: what a Look's settings would cut over [start, end), whole shots; nothing is saved. */
export interface LookCuts {
  start: number;
  end: number;
  shots: Shot[];
}

// ---- Export: where it saves, the poster, the description, frame rate, MP3 (engine api/export_saving.py,
// api/export_publish.py, export/rate.py) ----

/** What to do when the file's name is taken: refuse with file_exists, replace it, or add " (2)". */
export type Exists = "ask" | "replace" | "both";
export type SoundFile = "wav" | "m4a" | "mp3";
/** "source": as the cameras film. 24, 30 and 60 are 23.976, 29.97 and 59.94 when the cameras are. */
export type ExportRate = "source" | "24" | "25" | "30" | "50" | "60";
export type Mp3Quality = "standard" | "high";

export interface ExportSettings {
  /** null: the default folder in Settings, else the project's own */
  folder: string | null;
  /** without an extension; null: the project's name */
  file_name: string | null;
  /** the picked poster (master s) */
  poster_t: number | null;
  /** the end of the YouTube description; null: as last written in any project */
  description_note: string | null;
  fps: ExportRate;
  mp3_quality: Mp3Quality;
  /** null: as last written in any project */
  artist: string | null;
  /** what the full set's video is made as; null: not chosen yet (YouTube, at the cameras' size) */
  video: Recipe | null;
}

export interface ExportSaves {
  folder: string;
  /** whose choice the folder is: this project's, the default in Settings, or nobody's (the project's own) */
  source: "picked" | "default" | "project";
  /** the folder isn't there (its drive is away) */
  missing: boolean;
  name: string;
  default_name: string;
  /** bytes free on that folder's disk; null when it can't be asked */
  free?: number | null;
}

export interface ExportRates {
  /** "29.97": what the cameras film at */
  source: string;
  /** what the export runs at */
  value: string;
  cameras: string[];
  mixed: boolean;
  /** `ok`: some camera films that many frames */
  choices: { id: Exclude<ExportRate, "source">; rate: string; ok: boolean }[];
  /** a camera's frames don't divide evenly into the export's */
  uneven: boolean;
}

export interface ExportDescription {
  text: string;
  note: string;
  length: number;
  /** the most characters YouTube takes */
  max: number;
}

export interface ExportView {
  saves: ExportSaves;
  rate: ExportRates;
  description: ExportDescription | null;
  artist: string;
}

export interface ExportFiles {
  /** the picked poster */
  poster?: string | null;
}

// ---- What a saved video is made as (engine project/models.py Recipe, export/recipe.py, api/export_video.py) ----

export type VideoCodec = "h264" | "hevc" | "prores";
export type ProresKind = "proxy" | "lt" | "422" | "hq" | "4444" | "xq";
export type VideoSize = "project" | "4320" | "2160" | "1440" | "1080" | "720" | "480" | "custom";
export type VideoRate = "source" | "23.976" | "24" | "25" | "29.97" | "30" | "48" | "50" | "59.94" | "60";
export type H264Profile = "high" | "main" | "baseline";
export type H264Level = "auto" | "3.0" | "3.1" | "3.2" | "4.0" | "4.1" | "4.2" | "5.0" | "5.1" | "5.2";
export type VideoSound = "aac" | "pcm16" | "pcm24" | "none";

/** Where a watermark is on one shape of frame, in shares: its center across and down, its width of the shorter side. */
export interface WatermarkPlace {
  x: number;
  y: number;
  size: number;
}

/** An image over a saved video; `places` by shape of frame (width / height, two decimals), the one set last at the end. */
export interface Watermark {
  image: string;
  name: string;
  width: number;
  height: number;
  on: boolean;
  opacity: number;
  places: Record<string, WatermarkPlace>;
}

/** POST /api/watermarks: BoothSync's own copy of an image. */
export interface WatermarkImage {
  id: string;
  name: string;
  width: number;
  height: number;
}

/** What was picked. A rate left null follows the preset, or the size, frame rate and format. */
export type VideoShape = "own" | "9:16" | "4:5" | "1:1";

export interface Recipe {
  /** the preset it came from, also once something was changed */
  preset: string | null;
  /** "own": the project's for the set, 9:16 for a clip */
  shape: VideoShape;
  /** in another shape: the whole picture with black around it, not a part of it filling the frame */
  fit: boolean;
  codec: VideoCodec;
  prores: ProresKind;
  container: "mp4" | "mov";
  /** the short side in pixels; "project": as cut */
  size: VideoSize;
  /** with size "custom" */
  width: number | null;
  height: number | null;
  fps: VideoRate;
  mbps: number | null;
  /** H.264 only */
  max_mbps: number | null;
  /** the whole file, in GB: it sets the rate */
  fit_gb: number | null;
  /** from before there were recipes: that version's rate, times this */
  old_times: number | null;
  profile: H264Profile;
  level: H264Level;
  /** seconds between whole pictures */
  keyframe_s: number;
  b_frames: boolean;
  /** the bright parts as they were, for an HDR screen: HEVC and ProRes only */
  hdr: boolean;
  sound: VideoSound;
  aac_kbps: 128 | 192 | 256 | 320;
  hz: 48000 | 44100;
  mono: boolean;
  watermark: Watermark | null;
}

/** The recipe with every number known. */
export interface MadeVideo {
  w: number;
  h: number;
  codec: VideoCodec;
  prores: ProresKind;
  mbps: number;
  max_mbps: number | null;
  profile: H264Profile;
  level: string;
  keyframe_s: number;
  b_frames: boolean;
  /** the bright parts as they were, for an HDR screen: HEVC and ProRes only */
  hdr: boolean;
  sound: VideoSound;
  aac_kbps: number;
  hz: number;
  mono: boolean;
  container: "mp4" | "mov";
  suffix: string;
  /** "29.97" */
  fps: string;
}

export interface VideoChoice {
  id: string;
  label: string;
  /** why it can't be picked here; null: it can */
  off: string | null;
}

export interface VideoPreset {
  id: string;
  name: string;
  /** "4K · H.264" */
  what: string;
  /** the user's own */
  mine: boolean;
  recipe: Recipe;
  /** the shapes a built-in one is offered for */
  shapes: VideoShape[];
}

export type VideoFor = "set" | "clip";

/** GET and PUT …/export/video */
export interface VideoView {
  for: VideoFor;
  recipe: Recipe;
  preset: { id: string; name: string; mine: boolean } | null;
  /** something is not as the preset has it */
  changed: boolean;
  made: MadeVideo;
  /** every video it makes, added up (the set's one, or all the clips) */
  seconds: number;
  bytes: number;
  render_s: number;
  options: { size: (VideoChoice & { w: number; h: number })[]; fps: VideoChoice[]; level: VideoChoice[] };
  /** why HDR can't be picked; null: it can */
  no_hdr: string | null;
  /** why this Mac can't make it; null: it can */
  off: string | null;
  notes: string[];
  /** what the platform would refuse */
  warnings: string[];
  presets: VideoPreset[];
  /** the ones it can have, its own first */
  shapes: { id: VideoShape; label: string }[];
  /** the cameras' pictures are cut to the shape, so their framing shows */
  crops: boolean;
  /** changes with that framing; null: it doesn't show */
  framed: string | null;
  /** the shape of its frame, as a watermark's places are kept by */
  shape: string;
  /** where the watermark is, in the export's pixels; null: none, or switched off */
  watermark: { x: number; y: number; w: number; h: number; percent: number; enlarged: boolean } | null;
  /** the one used last, to offer where there is none (switched off) */
  last_watermark: Watermark | null;
}

export interface OwnVideoPreset {
  id: string;
  name: string;
  recipe: Recipe;
}
