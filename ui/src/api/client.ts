import type { FollowStatus, Path360 } from "../lib/aim";
import { desktop } from "../lib/desktop";
import { tellOffline } from "../lib/offline";
import type {
  SphereView,
  AddedSounds,
  AiConnection,
  AiStep,
  AnalysisView,
  FolderPlan,
  OverrideOp,
  Camera,
  ColorProfile,
  CameraPatch,
  EditSettingsPatch,
  EffectSettingsPatch,
  ClipOp,
  ClipsExportResult,
  ExportResult,
  FramingPatch,
  FramingCheck,
  FramingState,
  Job,
  LocateAnswer,
  MakeSetsBody,
  MoveTo,
  MotionCatalogue,
  MotionPreset,
  PeopleSamples,
  ExportSettings,
  ExportView,
  ClipsLengthResult,
  ClipsResult,
  CarryGroup, CarryResult, CarryView, ClipCrowd,
  Clip, DjPick,
  ProjectDefaults,
  EditView,
  EngineEvent,
  EventSetIn,
  EventView,
  GenerateBody,
  Fps,
  Health,
  PickKind,
  PickResult,
  PremiereInfo,
  Project,
  ProjectSettingsPatch,
  ProjectSummary,
  ShotOp,
  Recording,
  Removed,
  RoomSound,
  StepsView,
  SyncResult,
  EnvelopeResult,
  WaveformResult, SoundCloudStatus, Tracklist, EffectSetting as EffectSettingT } from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  detail: string;
  /** a refusal in plain words the UI can show as it is (a shot op the engine won't do); absent otherwise */
  reason?: string;
  /** the engine's whole answer, for the refusals that carry more (file_exists: `name`, `original`) */
  data?: Record<string, unknown>;

  constructor(status: number, code: string, detail = "", reason?: string, data?: Record<string, unknown>) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    if (reason) this.reason = reason;
    if (data) this.data = data;
  }
}

function describe(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * How long a request may take before it fails as `timeout` (ms). Reads are short: a view that hasn't
 * come in 20 s isn't coming. A change gets a minute. `long` is for the calls that do real work before
 * they answer (generate, export, sorting a folder, an upload).
 */
export const TIMEOUTS = { read: 20_000, change: 60_000, long: 600_000 };
let limits = TIMEOUTS;
/** Tests only: shorter limits; null puts the real ones back. */
export function setTimeoutsForTest(t: typeof TIMEOUTS | null): void {
  limits = t ?? TIMEOUTS;
}

interface SendOptions {
  /** "change": a read that can need as long as a change; "long": the call does real work before it answers; null: it waits for the person (the file picker), so no limit */
  timeout?: "change" | "long" | null;
  /** a body sent as it is (a file's bytes) instead of JSON */
  raw?: BodyInit;
  /** the caller's own way to stop it, a change too: it then fails as `aborted` */
  signal?: AbortSignal;
}

let ambient: AbortSignal | undefined;
/**
 * Run `call`; the reads (GETs) it starts are cancelled when `signal` aborts (a screen left, another
 * project opened). They then reject with ApiError `aborted` (see `isAborted`). Changes are never
 * cancelled this way: a change the person made is sent even if they move on.
 */
export function withAbort<T>(signal: AbortSignal, call: () => T): T {
  const was = ambient;
  ambient = signal;
  try {
    return call();
  } finally {
    ambient = was;
  }
}

/** The request was cancelled by its own caller (`withAbort`): nothing to show. */
export const isAborted = (e: unknown): boolean => e instanceof ApiError && e.code === "aborted";
/** The request ran out of time. For a change: it wasn't confirmed, and nothing later waits on it. */
export const isTimeout = (e: unknown): boolean => e instanceof ApiError && e.code === "timeout";

/** One signal that aborts when any of `signals` does. */
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (signals.length === 1) return signals[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const ctl = new AbortController();
  for (const s of signals) {
    if (s.aborted) ctl.abort(s.reason);
    else s.addEventListener("abort", () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new DOMException("timed out", "TimeoutError")), ms);
  return ctl.signal;
}

const PROJECT_URL = /^\/api\/projects\/([^/?]+)/;
const changes = new Map<string, { out: number; settledAt: number | null }>();
/**
 * This window's own change requests to a project: how many are out, and when the last one settled
 * (`performance.now()`). The engine's `project_changed` doesn't say who caused it; with this a hook can
 * tell that a read it started after our last change settled already has that change in it (audit U3).
 */
export function ownChanges(projectId: string): { out: number; settledAt: number | null } {
  return changes.get(projectId) ?? { out: 0, settledAt: null };
}
/** Count a change request to a project while it is out; returns what to call when it settles. */
function noteChange(url: string): () => void {
  const m = PROJECT_URL.exec(url);
  if (!m) return () => {};
  const id = decodeURIComponent(m[1]);
  const cur = changes.get(id) ?? { out: 0, settledAt: null };
  changes.set(id, { ...cur, out: cur.out + 1 });
  return () => {
    const now = changes.get(id)!;
    changes.set(id, { out: Math.max(0, now.out - 1), settledAt: performance.now() });
  };
}

const removedListeners = new Set<(projectId: string) => void>();
/**
 * Call `fn` with a project's id once the engine has removed it from BoothSync (a `DELETE` of the project
 * itself that succeeded), whoever asked. For dropping what this Mac remembers about it. Returns a
 * function that stops listening.
 */
export function onProjectRemoved(fn: (projectId: string) => void): () => void {
  removedListeners.add(fn);
  return () => void removedListeners.delete(fn);
}
const PROJECT_ITSELF = /^\/api\/projects\/([^/?]+)\/?(?:\?.*)?$/;
function noteRemoved(method: string, url: string) {
  const m = method === "DELETE" ? PROJECT_ITSELF.exec(url) : null;
  if (!m) return;
  const id = decodeURIComponent(m[1]);
  for (const fn of removedListeners) {
    try {
      fn(id);
    } catch {
      /* a listener's trouble is not the caller's */
    }
  }
}

interface Sent {
  res: Response;
  /** what a failure while reading the body was: a timeout, a cancel, or the network */
  failure: (e: unknown) => ApiError;
}

/** Send one request; resolves with the response when it is ok, else throws the ApiError (network failures, timeouts and cancels too). */
async function send(method: string, url: string, body?: unknown, opts: SendOptions = {}): Promise<Sent> {
  // read synchronously, at call time: `withAbort` only covers the call it wraps
  const read = method === "GET";
  const scope = read ? ambient : undefined;
  const ms = opts.timeout === null ? null : opts.timeout === "long" ? limits.long : read && opts.timeout !== "change" ? limits.read : limits.change;
  const timer = ms === null ? undefined : timeoutSignal(ms);
  const signals = [timer, scope, opts.signal].filter((s): s is AbortSignal => !!s);
  const failure = (e: unknown): ApiError => {
    if (scope?.aborted || opts.signal?.aborted) return new ApiError(0, "aborted", "");
    // `detail` says what ran out of time, for the message: a read can be asked again, a change wasn't saved
    if (timer?.aborted) return new ApiError(0, "timeout", read ? "read" : "change");
    return new ApiError(0, "network", e instanceof Error ? e.message : String(e));
  };
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: signals.length ? anySignal(signals) : undefined,
    });
  } catch (e) {
    throw failure(e);
  }
  if (!res.ok) {
    let data: Record<string, unknown> | null = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON error body */
    }
    // A gateway's own answer (no engine JSON in it) means nothing is running behind it: the same as no
    // answer at all, so the screen says "Can't reach the engine", never a raw "Bad Gateway".
    if (data === null && (res.status === 502 || res.status === 503 || res.status === 504)) throw new ApiError(0, "network", res.statusText);
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    if (code === "project_offline") tellOffline();
    // Engine errors carry `detail`, sometimes `path`; FastAPI validation errors carry a `detail` list.
    const detail = describe(data?.detail ?? data?.path ?? res.statusText);
    throw new ApiError(res.status, code, detail, typeof data?.reason === "string" ? data.reason : undefined, data ?? undefined);
  }
  return { res, failure };
}

/** Read an answer's body; one that stalls or is cut off after the headers fails like the request itself. */
async function read<T>({ res, failure }: Sent, body: (res: Response) => Promise<T>): Promise<T> {
  try {
    return await body(res);
  } catch (e) {
    throw failure(e);
  }
}

async function request<T>(method: string, url: string, body?: unknown, opts?: SendOptions): Promise<T> {
  const settled = method === "GET" ? null : noteChange(url);
  try {
    const sent = await send(method, url, body, opts);
    noteRemoved(method, url);
    return await read(sent, (res) => res.json() as Promise<T>);
  } finally {
    settled?.();
  }
}

/** Like `request` for an answer with no body (204). */
async function requestVoid(method: string, url: string, body?: unknown, opts?: SendOptions): Promise<void> {
  const settled = method === "GET" ? null : noteChange(url);
  try {
    await send(method, url, body, opts);
    noteRemoved(method, url);
  } finally {
    settled?.();
  }
}

/** For the calls that do real work before they answer. */
const LONG: SendOptions = { timeout: "long" };

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const seg = encodeURIComponent;

/** The calls of an edit, bound to the set's edit or a clip's (`api.clipEdit`). */
export interface EditCalls {
  getEdit: () => Promise<EditView>;
  generateEdit: (body?: GenerateBody) => Promise<EditView>;
  patchEditSettings: (patch: EditSettingsPatch) => Promise<EditView>;
  patchShots: (ops: ShotOp[]) => Promise<EditView>;
  patchEffects: (patch: EffectSettingsPatch) => Promise<EditView>;
  applyMotionPreset: (body: MotionPresetBody) => Promise<EditView>;
}

/** Motion of the whole set (or clip) becomes this preset's; `clear_overrides`: songs, section types and sections lose their own. */
export interface MotionPresetBody {
  preset_id: string;
  clear_overrides?: boolean;
}

export const api = {
  health: () => request<Health>("GET", "/api/health"),

  listProjects: () => request<ProjectSummary[]>("GET", "/api/projects"),
  /** `event`: a whole night with several sets, whose last step is Sets */
  createProject: (name: string, folder?: string, event = false) =>
    request<Project>("POST", "/api/projects", { name, ...(folder && { folder }), ...(event && { event }) }, LONG),
  getProject: (id: string) => request<Project>("GET", base(id)),
  /** the display name only: the project's folder on disk keeps its name */
  renameProject: (id: string, name: string) => request<Project>("PATCH", base(id), { name }),
  projectJobs: (id: string) => request<Job[]>("GET", `${base(id)}/jobs`),
  /** `parts`: every file of it, when its recorder cut it into several (they are joined first, which can take a minute) */
  setMaster: (id: string, path: string, parts?: string[]) => request<Project>("PUT", `${base(id)}/master`, parts ? { path, parts } : { path }, parts ? LONG : undefined),
  /** pasted text, or a SoundCloud playlist link (in `text` or `url`) */
  setTracklist: (id: string, body: { text?: string; url?: string }) => request<Tracklist>("PUT", `${base(id)}/tracklist`, body, LONG),
  /** what new projects start from (Settings) */
  getDefaults: () => request<ProjectDefaults>("GET", "/api/defaults"),
  patchDefaults: (patch: Partial<Pick<ProjectDefaults, "energy" | "plan" | "export_folder">> & { motion?: EffectSettingT; look?: LookSettings }) => request<ProjectDefaults>("PATCH", "/api/defaults", patch),
  /** a dropped track file's bytes, kept in the project's tracks/ folder; its path for addTrackFiles */
  uploadTrackFile: (id: string, file: File): Promise<{ path: string }> =>
    request<{ path: string }>("PUT", `${base(id)}/tracklist/upload?name=${encodeURIComponent(file.name)}`, undefined, { timeout: "long", raw: file }),
  /** find the user's own track files in the set (a job) */
  addTrackFiles: (id: string, paths: string[]) => request<Job>("POST", `${base(id)}/tracklist/files`, { paths }, LONG),
  /** the user's own SoundCloud API key (Artist Pro): whether one is set; the secret never comes back */
  soundcloudStatus: () => request<SoundCloudStatus>("GET", "/api/soundcloud"),
  connectSoundcloud: (client_id: string, client_secret: string) => request<SoundCloudStatus>("PUT", "/api/soundcloud", { client_id, client_secret }),
  disconnectSoundcloud: () => request<SoundCloudStatus>("DELETE", "/api/soundcloud"),
  /** what a dropped set folder holds, sorted (nothing is changed); `files`: files dropped without their folder */
  sortFolder: (id: string, path: string, files?: string[]) =>
    request<FolderPlan>("POST", `${base(id)}/sort-folder`, files ? { path, files } : { path }, LONG),
  addCamera: (id: string, label?: string) => request<Camera>("POST", `${base(id)}/cameras`, label ? { label } : {}),
  patchCamera: (id: string, camId: string, patch: CameraPatch) =>
    request<Camera>("PATCH", `${base(id)}/cameras/${seg(camId)}`, patch),
  /** Another angle of a 360 camera; without a view it looks away from the ones there are. */
  addAngle: (id: string, camId: string, angle: { label?: string; view?: SphereView } = {}) => request<Camera>("POST", `${base(id)}/cameras/${seg(camId)}/angles`, angle),
  /** `follow`: whether it turns with the DJ; left out, as it did */
  aimAngle: (id: string, camId: string, view: SphereView, follow?: boolean) => request<Camera>("PUT", `${base(id)}/cameras/${seg(camId)}/view`, follow === undefined ? view : { ...view, follow }),
  /** The DJ's way around a 360 recording, for a view that looks about there; asking starts the look. `again`: after a failed one. */
  followDj: (id: string, recId: string, view: SphereView, again = false) =>
    request<{ status: Exclude<FollowStatus, "asking">; progress: number; path: Path360 | null; picks?: DjPick[] }>("POST", `${base(id)}/follow`, { rec_id: recId, view, again }),
  /** Take the camera's 2:1 files as 360, or as ordinary pictures. */
  set360: (id: string, camId: string, on: boolean) => request<Camera>("PUT", `${base(id)}/cameras/${seg(camId)}/sphere`, { on }),
  /** Everything a 360 camera sees (a JPEG, 2:1); `v` changes when its footage does. */
  sphereUrl: (id: string, camId: string, v: string) => `${base(id)}/cameras/${seg(camId)}/sphere?${new URLSearchParams({ v })}`,
  /** Sound files: the music when there is none yet, else room sounds (parts of one recording become one). */
  addSounds: (id: string, paths: string[], roomId?: string) =>
    request<AddedSounds>("POST", `${base(id)}/sounds`, roomId ? { paths, room_id: roomId } : { paths }, LONG),
  /** `what`: a room sound's id, or "music". */
  setSoundKind: (id: string, what: string, kind: "music" | "room") => request<Project>("PUT", `${base(id)}/sound-kind`, { id: what, kind }, LONG),
  patchRoom: (id: string, roomId: string, patch: { label?: string; audio_pair?: number; mic_distance_m?: number; track?: string; on?: boolean; /** every take's tracks as they were */ tracks?: { rec: string; on: string[]; chosen: boolean }[] }) =>
    request<RoomSound>("PATCH", `${base(id)}/rooms/${seg(roomId)}`, patch),
  deleteRoom: (id: string, roomId: string) => request<{ ok: true; removed: Removed }>("DELETE", `${base(id)}/rooms/${seg(roomId)}`),
  deleteCamera: (id: string, camId: string) => request<{ ok: true; removed: Removed }>("DELETE", `${base(id)}/cameras/${seg(camId)}`),
  importFiles: (id: string, camId: string, paths: string[]) =>
    request<Job>("POST", `${base(id)}/cameras/${seg(camId)}/files`, { paths }, LONG),
  /** One warning marked as fine, or waiting again. */
  setChecked: (id: string, key: string, on: boolean) => request<Project>("PUT", `${base(id)}/checked`, { key, on }),
  patchSettings: (id: string, patch: ProjectSettingsPatch) => request<Project>("PATCH", `${base(id)}/settings`, patch),

  setColor: (id: string, recId: string, profile: ColorProfile | null) =>
    request<Recording>("PUT", `${base(id)}/recordings/${seg(recId)}/color`, { profile }),
  deleteRecording: (id: string, recId: string) => request<{ ok: true; removed: Removed }>("DELETE", `${base(id)}/recordings/${seg(recId)}`),
  /** What a delete (or undoImport) handed over goes back exactly as it was, and what was still being made of it starts again. */
  putBack: (id: string, removed: Removed[]) => request<{ ok: true; recordings: string[] }>("POST", `${base(id)}/put-back`, { removed }),
  /** Takes back what an import added, or stops it. */
  undoImport: (id: string, jobId: string) => request<{ ok: true; removed: Removed[] }>("POST", `${base(id)}/imports/${seg(jobId)}/undo`),
  /** To another camera, or one of its own. A camera left with nothing goes. Answers with the camera it is in now. */
  moveRecording: (id: string, recId: string, to: MoveTo) => request<Camera>("POST", `${base(id)}/recordings/${seg(recId)}/move`, to),
  processRecording: (id: string, recId: string) => request<Job[]>("POST", `${base(id)}/recordings/${seg(recId)}/process`),
  cancelJob: (jobId: string) => request<Job>("POST", `/api/jobs/${seg(jobId)}/cancel`),
  retryJob: (jobId: string) => request<Job>("POST", `/api/jobs/${seg(jobId)}/retry`),
  acceptSync: (id: string, recId: string) => request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/accept`),
  unacceptSync: (id: string, recId: string) => request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/unaccept`),
  /**
   * Find missing files in these files and folders. `recId`: one recording, or "master" for the music; without it
   * everything that is missing. A big drive takes a while to look through, so it has no time limit.
   */
  locate: (id: string, paths: string[], recId?: string) =>
    request<LocateAnswer>("POST", `${base(id)}/locate`, { paths, ...(recId && { rec_id: recId }) }, { timeout: null }),
  resyncOne: (id: string, recId: string) => request<Job>("POST", `${base(id)}/sync/${seg(recId)}`),
  resync: (id: string) => request<Job[]>("POST", `${base(id)}/sync`),
  nudge: (id: string, recId: string, deltaS: number) =>
    request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/nudge`, { delta_s: deltaS }),
  setManualOffset: (id: string, recId: string, offsetS: number) =>
    request<SyncResult>("PUT", `${base(id)}/sync/${seg(recId)}`, { offset_s: offsetS }),

  /** Media URLs are used directly as <video>/<audio> src; the engine serves HTTP Range. */
  proxyUrl: (id: string, recId: string) => `${base(id)}/proxies/${seg(recId)}`,
  /** File `n` of a recording as it was filmed, to watch until its preview is made. */
  originalUrl: (id: string, recId: string, n: number) => `${base(id)}/originals/${seg(recId)}/${n}`,
  /** A JPEG of recording time `t` (s): the frame a held_frame cut shows. */
  /** `colour`: names the colour it is in, so another one is asked for again */
  stillUrl: (id: string, recId: string, t: number, colour?: string | null, aspect?: number) => `${base(id)}/proxies/${seg(recId)}/still?${new URLSearchParams({ t: t.toFixed(3), ...(colour ? { v: colour } : {}), ...(aspect ? { aspect: aspect.toFixed(4) } : {}) })}`,
  masterUrl: (id: string) => `${base(id)}/master`,
  /** A finished MP4 render, by its file name in the project's exports/ folder (the engine serves only those). */
  renderUrl: (id: string, path: string) => `${base(id)}/export/renders/${seg(path.split("/").pop() ?? path)}`,
  /** A 108 x 192 JPEG of the clip's first cut; `key` is the list's `thumb_key`, so a changed picture is fetched again. */
  clipThumbUrl: (id: string, clipId: string, key: string) => `${base(id)}/clips/${seg(clipId)}/thumb?${new URLSearchParams({ k: key })}`,
  /** 16-bit PCM WAV of exactly [start, end] (master time for "master", recording time for a recording id), max 30 s. */
  audioUrl: (id: string, source: string, start: number, end: number) =>
    `${base(id)}/audio?${new URLSearchParams({ source, start: start.toFixed(6), end: end.toFixed(6) })}`,
  /** Min/max peaks of [start, end]; `{ bands: true }` adds low / mid / high band levels (0..1) per point. */
  waveform: (id: string, source: string, start: number, end: number, points = 1000, opts: { bands?: boolean } = {}) =>
    request<WaveformResult>(
      "GET",
      `${base(id)}/waveform?${new URLSearchParams({
        source,
        start: String(start),
        end: String(end),
        points: String(points),
        ...(opts.bands ? { bands: "1" } : {}),
      })}`,
    ),
  /** Beat (onset) envelope of [start, end], `points` values in 0..1 normalised per request; same time convention as waveform. Max 60 s. */
  getEnvelope: (id: string, source: string, start: number, end: number, points: number) =>
    request<EnvelopeResult>(
      "GET",
      `${base(id)}/envelope?${new URLSearchParams({
        source,
        start: String(start),
        end: String(end),
        points: String(points),
      })}`,
    ),

  /** The effective music analysis with its status (GET also queues a due analysis on the engine). */
  getAnalysis: (id: string) => request<AnalysisView>("GET", `${base(id)}/analysis`),
  /** Re-run the music analysis: 409 analysis_running, 400 master_offline / no_master. */
  reanalyze: (id: string) => request<Job>("POST", `${base(id)}/analysis`, undefined, LONG),
  /** Apply override ops, all or nothing; answers with the new analysis view. 400 invalid_op, 409 stale / no_analysis. */
  patchOverrides: (id: string, ops: OverrideOp[]) => request<AnalysisView>("PATCH", `${base(id)}/analysis/overrides`, { ops }),
  deleteStems: (id: string) => request<{ deleted: boolean; freed_bytes: number }>("DELETE", `${base(id)}/analysis/stems`),

  /** Which of the eight steps are done, for the step bar before the Timeline has loaded. */
  getSteps: (id: string) => request<StepsView>("GET", `${base(id)}/steps`),

  /** The generated edit with its status (GET also queues the footage checks). 409s: none. */
  getEdit: (id: string) => request<EditView>("GET", `${base(id)}/edit`),
  /** Generate, re-cut (all or a range) or Update edit (keep_seed). 409 no_analysis / no_synced_camera / no_edit. */
  generateEdit: (id: string, body: GenerateBody = {}) => request<EditView>("POST", `${base(id)}/edit/generate`, body, LONG),
  /** Save settings; an existing edit is regenerated with the same seed. 400 invalid_settings. */
  patchEditSettings: (id: string, patch: EditSettingsPatch) => request<EditView>("PATCH", `${base(id)}/edit/settings`, patch, LONG),
  /** Shot ops, all or nothing. 400 invalid_op (with index), 409 no_edit / edit_unreadable. */
  patchShots: (id: string, ops: ShotOp[]) => request<EditView>("PATCH", `${base(id)}/edit/shots`, { ops }),
  /** Save effect settings (any kinds; `parts` replaces the list) and re-place the edit's effects; the cut is untouched. 400 invalid_body. */
  patchEffects: (id: string, patch: EffectSettingsPatch) => request<EditView>("PATCH", `${base(id)}/edit/effects`, patch),
  /** 404 unknown_preset. */
  applyMotionPreset: (id: string, body: MotionPresetBody) => request<EditView>("POST", `${base(id)}/edit/effects/preset`, body),
  /** Motion's numbers (what the panel's controls are built from) and every preset, the app's own first. */
  getMotion: () => request<MotionCatalogue>("GET", "/api/motion"),
  /** Save the user's own preset; one of theirs by that name is replaced. 400 invalid_name. */
  saveMotionPreset: (name: string, setting: EffectSettingT) => request<MotionPreset>("POST", "/api/motion/presets", { name, setting }),
  /** 400 invalid_name (another preset has it), 404 unknown_preset. */
  renameMotionPreset: (presetId: string, name: string) => request<MotionPreset>("PATCH", `/api/motion/presets/${seg(presetId)}`, { name }),
  /** Delete one of the user's own. 404 unknown_preset. */
  deleteMotionPreset: (presetId: string) => request<{ ok: true }>("DELETE", `/api/motion/presets/${seg(presetId)}`),
  /**
   * A clip's own edit: the same calls and answers as the set's (plus `clip` in the view). Generate takes
   * `copy`; shot ops add set_span and set_framing. 404 unknown_clip; 409 edit_stale when the clip's
   * range moved since its edit was made (only restore and set_span then).
   */
  clipEdit: (id: string, clipId: string): EditCalls => {
    const url = `${base(id)}/clips/${seg(clipId)}/edit`;
    return {
      getEdit: () => request<EditView>("GET", url),
      generateEdit: (body: GenerateBody = {}) => request<EditView>("POST", `${url}/generate`, body, LONG),
      patchEditSettings: (patch: EditSettingsPatch) => request<EditView>("PATCH", `${url}/settings`, patch, LONG),
      patchShots: (ops: ShotOp[]) => request<EditView>("PATCH", `${url}/shots`, { ops }),
      patchEffects: (patch: EffectSettingsPatch) => request<EditView>("PATCH", `${url}/effects`, patch),
      applyMotionPreset: (body: MotionPresetBody) => request<EditView>("POST", `${url}/effects/preset`, body),
    };
  },
  /** Save this project's Energy and effect settings as what new projects start from. */
  saveDefaultsFromProject: (id: string) => request<ProjectDefaults>("POST", `/api/defaults/from-project/${seg(id)}`),

  /** An event's sets, in the order of the night. 409 not_an_event. */
  getEvent: (id: string) => request<EventView>("GET", `${base(id)}/event`),
  /** Makes the project an event. 409 has_edits until `sure`: its cuts and clips don't come along to the sets. */
  makeEvent: (id: string, sure = false) => request<EventView>("PUT", `${base(id)}/event`, { sure }),
  /** The answer to "Is there more than one set in here?", so it isn't asked again. */
  itIsOneSet: (id: string) => request<{ ok: true }>("POST", `${base(id)}/event/one-set`),
  /** Back to one set. 409 sets_made. */
  undoEvent: (id: string) => request<{ ok: boolean }>("DELETE", `${base(id)}/event`),
  /** Every set at once; one that has a project stays as it was made. */
  putEventSets: (id: string, sets: EventSetIn[]) => request<EventView>("PUT", `${base(id)}/event/sets`, { sets }),
  /** A project for each set that has none. 409 not_ready, needs_look (`count`, `left_out`: those in no set), needs_space (`bytes`), still_working. */
  makeSets: (id: string, body: MakeSetsBody) => request<EventView>("POST", `${base(id)}/event/make`, body, LONG),
  putBackSet: (id: string, setId: string) => request<EventView>("POST", `${base(id)}/event/sets/${seg(setId)}/put-back`, undefined, LONG),
  makeSetAgain: (id: string, setId: string, body: MakeSetsBody) => request<EventView>("POST", `${base(id)}/event/sets/${seg(setId)}/make-again`, body, LONG),
  /** The other sets of a set's event, and whose settings it was given last. 409 not_a_set. */
  getCarry: (id: string) => request<CarryView>("GET", `${base(id)}/carry`),
  /** Use this set's settings of those groups on other sets of its event. Their cuts stay. */
  carry: (id: string, to: string[], groups: CarryGroup[]) => request<CarryResult>("POST", `${base(id)}/carry`, { to, groups }, LONG),
  /** Cut this set again with what it was given; `undoCarry` brings its cuts back too. */
  recutCarried: (id: string) => request<{ ok: true }>("POST", `${base(id)}/carry/recut`, undefined, LONG),
  /** Take back what this set was given. 409 changed_since until `sure`. */
  undoCarry: (id: string, sure = false) => request<{ ok: true }>("POST", `${base(id)}/carry/undo`, { sure }, LONG),
  /** The clip bank, sorted by start. */
  getClips: (id: string) => request<{ clips: Clip[]; crowd?: ClipCrowd }>("GET", `${base(id)}/clips`),
  /** The crowd sound every clip gets. */
  patchClipCrowd: (id: string, patch: Partial<ClipCrowd>) => request<ClipCrowd>("PATCH", `${base(id)}/clips/crowd`, patch),
  /** Clip ops, all or nothing. 400 invalid_op (with index), 409 no_analysis for add_drop / add_span. */
  patchClips: (id: string, ops: ClipOp[]) => request<ClipsResult>("PATCH", `${base(id)}/clips`, { ops }),
  /** Several clips made as long as `seconds` allows, in whole bars (15 to 60): each keeps its start. Each clip stands alone. */
  setClipsLength: (id: string, ids: string[], seconds: number) => request<ClipsLengthResult>("POST", `${base(id)}/clips/length`, { ids, seconds }),
  /** Clips put back where `before` of a length change says they were. */
  setClipsSpans: (id: string, spans: ClipsLengthResult["before"]) => request<ClipsLengthResult>("POST", `${base(id)}/clips/length`, { spans }),

  /** The Premiere export: its settings, what they come to, and whether it can run. */
  // the first answer after a launch works out the whole sequence: a busy Mac can need longer than a read gets
  getExport: (id: string) => request<ExportView>("GET", `${base(id)}/export`, undefined, { timeout: "change" }),
  /** Matched camera colour: switch it, or choose the reference camera. Answers the export view. */
  patchColour: (id: string, patch: { on?: boolean; reference_id?: string | null; strength?: number }) => request<ExportView>("PATCH", `${base(id)}/export/colour`, patch, LONG),
  /** Partial settings. 400 invalid_body / no_sound. Answers with the new view. */
  patchExport: (id: string, patch: Partial<ExportSettings>) => request<ExportView>("PATCH", `${base(id)}/export/settings`, patch),
  /** Write the Premiere project. 409 no_edit / edit_stale / no_analysis / master_offline / music_too_short. */
  exportPremiere: (id: string, exists: Exists = "ask") => request<ExportResult>("POST", `${base(id)}/export/premiere`, { exists }, LONG),
  /**
   * One vertical sequence per clip, all in one file. Clips that can't go (length, stale edit) are
   * `skipped` with a reason. 400 invalid_body; 404 unknown_clip; 409 no_analysis / no_synced_camera /
   * master_offline / nothing_to_export.
   */
  exportClips: (id: string, ids: string[] | "all") => request<ClipsExportResult>("POST", `${base(id)}/export/clips`, { ids }, LONG),
  /** Show a file of the exports folder in Finder. */
  revealExport: (id: string, path: string) => requestVoid("POST", `${base(id)}/export/reveal`, { path }),
  /** Open an exported .xml in the newest Premiere Pro. 400 outside_exports / not_xml; 404 not_found; 409 premiere_not_found. */
  openInPremiere: (id: string, path: string) => requestVoid("POST", `${base(id)}/export/open-premiere`, { path }),
  /** Whether Premiere Pro is installed on this Mac. */
  getPremiere: () => request<PremiereInfo>("GET", "/api/system/premiere"),

  /** Each camera's vertical framing and whether its footage has been looked through for people. */
  getFraming: (id: string) => request<FramingState>("GET", `${base(id)}/framing`),
  /** Per camera, the fields to replace, all or nothing. 400 invalid_framing / unknown_camera. Answers as GET. */
  patchFraming: (id: string, patch: FramingPatch) => request<FramingState>("PATCH", `${base(id)}/framing`, patch),
  /** Queue a people job for each of the camera's recordings not done or running; `no_proxy`: the recordings without a proxy file (framed Fixed). 404 unknown_camera. */
  findPeople: (id: string, cameraId: string) =>
    request<{ jobs: Job[]; no_proxy: string[] }>("POST", `${base(id)}/framing/${seg(cameraId)}/find-people`, undefined, LONG),
  /** The people seen in a recording's proxy (what a Follow path is computed from). 404 no_people. */
  peopleSamples: (id: string, recId: string) => request<PeopleSamples>("GET", `${base(id)}/people/${seg(recId)}`),

  /** Where the DJ's head is at a time of the recording. 404 no_people (nobody has been looked for) / no_dj (never seen). */
  djAt: (id: string, recId: string, t: number) => request<{ x: number; y: number }>("GET", `${base(id)}/people/${seg(recId)}/dj?t=${Math.max(0, t).toFixed(3)}`),

  /** Native macOS picker run by the engine. Resolves with no paths when cancelled. */
  pick: (kind: PickKind): Promise<PickResult> => desktop()?.pick(kind) ?? request<PickResult>("POST", "/api/system/pick", { kind }, { timeout: null }),
};

/** The audio of the first or last seconds of the export (for a play button); the answer carries X-Window-Start. */
export const exportPreviewUrl = (id: string, which: "intro" | "outro" | "crowd") => `${base(id)}/export/preview?which=${which}`;
/** A clip's first 30 s as master plus the clips' crowd sound. */
export const clipCrowdPreviewUrl = (id: string, clipId: string) => `${base(id)}/export/preview?${new URLSearchParams({ which: "clip", clip_id: clipId })}`;
/** A camera's picture at one of the 16 measured moments, as filmed or matched. */
export const colourFrameUrl = (id: string, cameraId: string, moment: number, matched: boolean) =>
  `${base(id)}/export/colour/frame?${new URLSearchParams({ camera_id: cameraId, moment: String(moment), matched: String(matched) })}`;
export const COLOUR_MOMENTS = 16;

export type { Fps };

const RECONNECT_MS = 1000;

/**
 * Subscribe to engine events over /ws. Reconnects every 1 s after a drop.
 * /ws has no replay, so on every (re)connect, including the first, the callback gets a
 * synthetic `{type: "reconnected"}` event (and `{type: "disconnected"}` on every drop): refetch your state then (GET .../jobs recovers jobs).
 * Returns an unsubscribe function.
 */
export function subscribe(onEvent: (e: EngineEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const connect = () => {
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(`${proto}//${location.host}/ws`);
    ws = sock;
    sock.onopen = () => onEvent({ type: "reconnected" });
    sock.onmessage = (m) => {
      let event: EngineEvent;
      try {
        event = JSON.parse(String(m.data)) as EngineEvent;
      } catch {
        return; // a malformed frame
      }
      try {
        onEvent(event);
      } catch (e) {
        console.error(`BoothSync: something listening for "${event?.type}" broke`, e);
      }
    };
    sock.onclose = () => {
      if (ws === sock) ws = null;
      if (stopped) return;
      onEvent({ type: "disconnected" });
      timer = setTimeout(connect, RECONNECT_MS);
    };
    sock.onerror = () => sock.close();
  };

  connect();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}

// ---- Projects on the list: open an existing folder, remove from the list, undo a removed tracklist ----
// (appended; its own import so the block above stays as it was)
import type { RemovedProject, RemovedTracklist } from "./types";

/**
 * Put an existing project folder (one with a project.json) on the list: a removed project, or one
 * whose folder moved (the same project then points at the new place). Refusals carry plain words in
 * `detail` (folder_not_found, not_a_project, already_open, project_copy, project_unreadable).
 */
export const openProjectFolder = (folder: string) => request<Project>("POST", "/api/projects/open", { folder });

/** Remove a project from BoothSync's list only: its folder, footage and exports are not touched. */
export const removeProject = (id: string) => request<RemovedProject>("DELETE", base(id));

/** Remove the tracklist, getting it back as it was: what `restoreTracklist` takes to undo it. */
export const removeTracklist = (id: string) => request<RemovedTracklist>("DELETE", `${base(id)}/tracklist`);

/** Put a removed tracklist back exactly as it was (its files and where each track plays too). */
export const restoreTracklist = (id: string, tracklist: Tracklist) => request<Tracklist>("PUT", `${base(id)}/tracklist/restore`, tracklist);

// ---- Shuffle with choices (engine api/cut_features.py) ----
// (appended; its own import so the block above stays as it was)
import type { ShuffleResult } from "./types";

/** The set's edit routes, or a clip's (`clipId`). */
const editBase = (id: string, clipId: string | null) => (clipId === null ? `${base(id)}/edit` : `${base(id)}/clips/${seg(clipId)}/edit`);

/** Up to three different cuts of [start, end] (widened to whole shots, locks kept); nothing is saved. 409 no_edit. */
export const shuffleEdit = (id: string, start: number, end: number, clipId: string | null = null) =>
  request<ShuffleResult>("POST", `${editBase(id, clipId)}/shuffle`, { start, end }, LONG);

/** Keep one choice: the range cut again from its seed, saved like a range re-cut. Answers with the edit view. */
export const applyShuffle = (id: string, start: number, end: number, seed: number, clipId: string | null = null) =>
  request<EditView>("POST", `${editBase(id, clipId)}/shuffle/apply`, { start, end, seed }, LONG);

// ---- Export sound and other outputs (engine api/export_features.py) ----
// (appended; its own import so the block above stays as it was)
import type { ExportProgress, FcpxmlResult, LoudnessInfo, MicDelay, RenderResult } from "./types";

/** A camera's mic distance from the speakers (m, 0–200). Answers the camera. */
export const patchCameraMic = (id: string, camId: string, mic_distance_m: number) =>
  request<Camera>("PATCH", `${base(id)}/export/cameras/${seg(camId)}`, { mic_distance_m });

/** How far the camera's mic was, measured from the lights; `distance_m` null with a `reason` when it can't be told. */
export const getMicDelay = (id: string, camId: string) => request<MicDelay>("GET", `${base(id)}/export/cameras/${seg(camId)}/mic-delay`, undefined, LONG);

/** The clips' sound (PA, ride, loudness). Answers the whole clip crowd setting. */
export const patchClipAudio = (id: string, patch: Partial<ClipCrowd>) => request<ClipCrowd>("PATCH", `${base(id)}/export/clip-audio`, patch);

/** The keys of ClipCrowd that …/export/clip-audio takes (the camera and level go to …/clips/crowd). */
export const CLIP_AUDIO_KEYS: readonly string[] = ["remove_pa", "ride", "loudness", "loudness_custom_lufs"];

/** The full set's mix measured as it would export now (it may render the crowd sound first). */
/** What the full-set export under way is doing (asked while POST /export/premiere waits). */
export const getExportProgress = (id: string) => request<ExportProgress>("GET", `${base(id)}/export/progress`);

export const getLoudness = (id: string) => request<LoudnessInfo>("GET", `${base(id)}/export/loudness`, undefined, LONG);

/** A Resolve / Final Cut file (FCPXML): the full set, or clips. */
export const exportFcpxml = (id: string, ids?: string[] | "all", exists: Exists = "ask") =>
  request<FcpxmlResult>("POST", `${base(id)}/export/fcpxml`, ids === undefined ? { exists } : { ids }, LONG);

/** The picture at master time `t` as the video (or a clip) has it, small; `v` changes when the picture may have. */
export const posterUrl = (id: string, t: number, v: number, clipId?: string) =>
  `${base(id)}/export/poster?${new URLSearchParams({ t: t.toFixed(3), ...(clipId && { clip_id: clipId }), v: String(v) })}`;
/** Save the picked poster at full size. 409 no_poster / no_picture / file_exists. */
export const savePoster = (id: string, exists: Exists, clipId?: string) => request<{ path: string }>("POST", `${base(id)}/export/poster`, { exists, ...(clipId && { clip_id: clipId }) }, LONG);
/** Save the YouTube description as a text file. 409 file_exists. */
export const saveDescription = (id: string, exists: Exists) => request<{ path: string }>("POST", `${base(id)}/export/description`, { exists }, LONG);

/** Start a render (a job, kind "render"): one clip or the full set as MP4, or the full set's sound. */
import type { ExportBatch, ExportQueue } from "./types";
/** `later`: at the end of the line. With the line paused, one added to it has no job yet. */
export const startRender = (id: string, what: { clip_id: string; later?: true } | { full_set: true; exists?: Exists; later?: true } | { graded: true } | { audio: SoundFile; exists?: Exists }) => request<Job>("POST", `${base(id)}/export/render`, what, LONG);
/** Several videos in one go: the clips first, the full set last. All are looked at before any is put in line. */
export const startBatch = (id: string, what: { full_set: boolean; clip_ids: string[]; exists?: Exists }) => request<ExportBatch>("POST", `${base(id)}/export/render/batch`, what, LONG);
/** The videos in line, from every project. Each change answers the list after it. */
export const exportsApi = {
  list: () => request<ExportQueue>("GET", "/api/exports"),
  goOn: () => request<ExportQueue>("POST", "/api/exports/continue"),
  order: (ids: string[]) => request<ExportQueue>("POST", "/api/exports/order", { ids }),
  retry: (id: string) => request<ExportQueue>("POST", `/api/exports/${id}/retry`),
  remove: (id: string) => request<ExportQueue>("DELETE", `/api/exports/${id}`),
  reveal: (id: string) => requestVoid("POST", `/api/exports/${id}/reveal`),
};

/** The finished render's file; 404 not_ready before it is done. */
export const renderResult = (id: string, jobId: string) => request<RenderResult>("GET", `${base(id)}/export/render/${seg(jobId)}`);

import type { Exists, SoundFile } from "./types";

// ---- Music features: app-wide music settings, drop intensity, track matches, DJ history, music folder, online lookup ----
// (appended; engine boothsync/api/music_features.py)
import type { MusicDrop, MusicLearning, MusicSettingsPatch, MusicSettingsView, MusicTrack, HistoryAlignment } from "./types";

export const music = {
  settings: () => request<MusicSettingsView>("GET", "/api/music/settings"),
  patchSettings: (patch: MusicSettingsPatch) => request<MusicSettingsView>("PATCH", "/api/music/settings", patch),
  learning: () => request<MusicLearning>("GET", "/api/music/learning"),
  /** forget what was learned and the answers so far (the analysis' own scores stand; projects keep their answers) */
  forget: () => request<MusicLearning>("DELETE", "/api/music/learning"),
  drops: (id: string) => request<{ drops: MusicDrop[]; crowd_heard: boolean }>("GET", `${base(id)}/music/drops`),
  tracks: (id: string) => request<{ tracks: MusicTrack[]; alignment: HistoryAlignment | null }>("GET", `${base(id)}/music/tracks`),
  /** a DJ history (rekordbox XML / text, Serato CSV, Traktor NML, CUE) becomes the tracklist: job "history" */
  importHistory: (id: string, body: { path: string; playlist?: string; place_files?: boolean }) => request<Job>("POST", `${base(id)}/music/history`, body, LONG),
  /** index the music folder and find its tracks in the set: job "library" */
  findInLibrary: (id: string, folder?: string) => request<Job>("POST", `${base(id)}/music/library`, folder ? { folder } : {}, LONG),
  /** AcoustID: job "lookup"; 409 lookup_unavailable without a key or fpcalc */
  lookup: (id: string) => request<Job>("POST", `${base(id)}/music/lookup`),
  lookupState: (id: string) => request<{ available: { ready: boolean; key_set: boolean; fpcalc: boolean; detail: string | null }; results: LookupResult[] | null }>("GET", `${base(id)}/music/lookup`),
};

// ---- Colour (engine boothsync/api/colour.py): every change answers the whole view ----
import type { AddedColourFiles, AutoGraded, AutoState, ColorProfile as Profile, ColourFile, ColourLevel, ColourLook, ColourSettings, FlatColour, Grade, GradeBack, GradeDraft, GradePreset, LogProfileId, OwnFileChanged } from "./types";

export const colourApi = {
  get: (id: string) => request<ColourSettings>("GET", `${base(id)}/colour`, undefined, LONG),
  /** The cameras whose strong colored light comes out flat, by the moments Auto grade has read. */
  flat: (id: string) => request<FlatColour[]>("GET", `${base(id)}/colour/flat`, undefined, LONG),
  /** How a camera was filmed; null = Auto. It shows at once; only a preview with another colour in it is made again.
   *  `match`: match the cameras in the same change. `asked`: only the clips whose files don't say. */
  setCamera: (id: string, camId: string, profile: Profile | null, also: { match?: true; asked?: true } = {}) =>
    request<ColourSettings>("PUT", `${base(id)}/colour/cameras/${seg(camId)}`, { profile, ...also }, LONG),
  /** A level's own look. `locked`: a cut's lock, put back by an undo (its own colour locks it). */
  setLook: (id: string, patch: Partial<ColourLook> & ColourLevel & { locked?: boolean }) => request<ColourSettings>("PATCH", `${base(id)}/colour/look`, patch, LONG),
  /** The level has the look around it again. */
  followLook: (id: string, level: ColourLevel, locked?: boolean) => request<ColourSettings>("PATCH", `${base(id)}/colour/look`, { ...level, name: null, locked }, LONG),
  /** A level's whole grade. null: a cut's `end`, which then has one colour all through again. */
  setGrade: (id: string, level: ColourLevel, grade: Grade | null, back?: GradeBack) => request<ColourSettings>("PUT", `${base(id)}/colour/grade`, { ...level, grade, ...back }, LONG),
  /** The same with the level's own look; null: it has the look around it. */
  setGradeAndLook: (id: string, level: ColourLevel, grade: Grade, look: ColourLook | null, back?: GradeBack) => request<ColourSettings>("PUT", `${base(id)}/colour/grade`, { ...level, grade, look, ...back }, LONG),
  /** The app's saved grades. Saving and using one are a project's: what a level has now, and where it goes. */
  presets: () => request<{ presets: GradePreset[] }>("GET", "/api/grade-presets"),
  savePreset: (id: string, level: ColourLevel, name: string) => request<GradePreset>("POST", `${base(id)}/colour/presets`, { ...level, name }),
  /** `added`: its colour file, when the project didn't have it. */
  usePreset: (id: string, level: ColourLevel, presetId: string) => request<ColourSettings & { added: string[] }>("POST", `${base(id)}/colour/presets/${seg(presetId)}`, level, LONG),
  renamePreset: (presetId: string, name: string) => request<GradePreset>("PATCH", `/api/grade-presets/${seg(presetId)}`, { name }),
  removePreset: (presetId: string) => request<{ ok: true }>("DELETE", `/api/grade-presets/${seg(presetId)}`),
  /** The table for a grade that isn't saved. Not a change, so it isn't counted as one of ours (`noteChange`). */
  draft: async (id: string, d: GradeDraft, signal?: AbortSignal): Promise<ArrayBuffer> => read(await send("POST", `${base(id)}/colour/draft`, d, { signal }), (res) => res.arrayBuffer()),
  /** What a spot in the picture says; `rgb` (0 to 1) is as the recording has it, before any table. */
  pick: async (id: string, d: GradeDraft & { rgb: [number, number, number] }) =>
    read(await send("POST", `${base(id)}/colour/pick`, d), (res) => res.json() as Promise<{ white: { temperature: number; tint: number } | null; hue: number | null }>),
  /** Every camera's Light settings, worked out from the whole set: seconds of reading the first time. 409 says what it needs. */
  autoGrade: (id: string, ask: { reference_id?: string; replace?: boolean } = {}) => request<AutoGraded>("POST", `${base(id)}/colour/auto`, ask, LONG),
  removeAuto: (id: string) => request<AutoGraded>("DELETE", `${base(id)}/colour/auto`, undefined, LONG),
  setAuto: (id: string, state: AutoState) => request<ColourSettings>("PUT", `${base(id)}/colour/auto`, state, LONG),
  /** The change of light at `start` is at `to` instead; null: its stretch is one with the one before. */
  moveLight: (id: string, start: number, to: number | null) => request<AutoGraded>("POST", `${base(id)}/colour/auto/light`, { start, to }, LONG),
  /** Colour files or folders of them, copied into the project. 400 bad_colour_file says which and why. */
  addFiles: (id: string, paths: string[]) => request<AddedColourFiles>("POST", `${base(id)}/colour/files`, { paths }, LONG),
  putFileBack: (id: string, file: ColourFile) => request<AddedColourFiles>("POST", `${base(id)}/colour/files`, { file: { id: file.id, name: file.name, made_for: file.made_for, sure: file.sure } }, LONG),
  madeFor: (id: string, fileId: string, made_for: LogProfileId | null) => request<ColourSettings>("PATCH", `${base(id)}/colour/files/${seg(fileId)}`, { made_for }, LONG),
  removeFile: (id: string, fileId: string) => request<ColourSettings>("DELETE", `${base(id)}/colour/files/${seg(fileId)}`, undefined, LONG),
  /** The maker's own colour file for a log curve, for every project; null = BoothSync's own. */
  setFile: (id: string, profile: LogProfileId, path: string | null) => request<OwnFileChanged>("POST", `${base(id)}/colour/file`, { profile, path }, LONG),
  /** Undo: the file an earlier change says it `replaced` is used again. 404 file_gone once the engine has started again. */
  putOwnFileBack: (id: string, profile: LogProfileId, replaced: string) => request<OwnFileChanged>("POST", `${base(id)}/colour/file`, { profile, replaced }, LONG),
};
const levelQuery = (level: ColourLevel) => Object.fromEntries(Object.entries(level).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
/** One moment of the set (or of a level) with a look on it, for its tile (`v` changes when the picture does). */
export const lookFrameUrl = (id: string, v: string, look: Pick<ColourLook, "name" | "file"> = { name: "natural" }, level: ColourLevel = {}) =>
  `${base(id)}/colour/frame?${new URLSearchParams({ v, name: look.name, ...(look.file && { file: look.file }), ...levelQuery(level) })}`;
/** The same moment with a saved grade on the level. */
export const presetFrameUrl = (id: string, v: string, preset: string, level: ColourLevel = {}) => `${base(id)}/colour/frame?${new URLSearchParams({ v, preset, ...levelQuery(level) })}`;
/** What was done on the Colour step as a colour file: the set's, or a level's with it. */
export const gradeFileUrl = (id: string, level: ColourLevel) => `${base(id)}/colour/export.cube?${new URLSearchParams(levelQuery(level))}`.replace(/\?$/, "");

// ---- Cuts' Looks (engine api/looks.py) ----
// (appended; its own import so the block above stays as it was)
import type { LookCuts, LookSettings, LookupResult, SavedLook } from "./types";

/** Every Look, the app's own first. */
export const getLooks = () => request<{ looks: SavedLook[] }>("GET", "/api/looks");
/** Save the user's own Look; one of theirs by that name is replaced. 400 invalid_name. */
export const saveLook = (name: string, settings: LookSettings) => request<SavedLook>("POST", "/api/looks", { name, settings });
/** 400 invalid_name (another Look has it), 404 unknown_look. */
export const renameLook = (lookId: string, name: string) => request<SavedLook>("PATCH", `/api/looks/${seg(lookId)}`, { name });
/** 404 unknown_look. */
export const deleteLook = (lookId: string) => request<{ ok: true }>("DELETE", `/api/looks/${seg(lookId)}`);
/** What a Look would cut there. Nothing is saved, so it isn't counted as a change of ours (`noteChange`). 409 no_edit. */
export const previewLook = async (id: string, start: number, end: number, settings: LookSettings): Promise<LookCuts> =>
  read(await send("POST", `${base(id)}/edit/preview`, { start, end, settings }, LONG), (res) => res.json() as Promise<LookCuts>);
/** The preview file's picture over [start, end] of recording time as a small file of its own; `start` is its first frame's time (a key frame at or before the one asked for). */
export const proxyPart = async (id: string, recId: string, start: number, end: number): Promise<{ src: string; start: number }> => {
  const at = `${base(id)}/proxies/${seg(recId)}`;
  const { t } = await request<{ t: number }>("GET", `${at}/key?${new URLSearchParams({ t: start.toFixed(3) })}`);
  return { src: `${at}/part?${new URLSearchParams({ start: t.toFixed(6), end: end.toFixed(3) })}`, start: t };
};

import type { OwnVideoPreset, Recipe, VideoFor, VideoView, WatermarkImage } from "./types";

/** What the saved videos are made as (engine api/export_video.py), and the user's own presets. */
export const watermarkUrl = (image: string) => `/api/watermarks/${encodeURIComponent(image)}`;

export const videoApi = {
  get: (id: string, which: VideoFor) => request<VideoView>("GET", `${base(id)}/export/video?for=${which}`, undefined, { timeout: "change" }),
  put: (id: string, which: VideoFor, recipe: Recipe | null) => request<VideoView>("PUT", `${base(id)}/export/video`, { for: which, recipe }),
  /** What a set in another shape shows of each camera, a moment of it in every song. */
  framing: (id: string) => request<FramingCheck>("GET", `${base(id)}/export/framing`),
  /** One finished frame, `t` seconds into the video; `w` px wide, or its own size. `whole`: all the camera filmed. `v`: what it is made from. */
  frameUrl: (id: string, q: { which: VideoFor; clipId?: string; t: number; w?: number; mark?: boolean; whole?: boolean; v: string }) =>
    `${base(id)}/export/video/frame?${new URLSearchParams({ for: q.which, t: q.t.toFixed(3), ...(q.clipId && { clip_id: q.clipId }), ...(q.w && { w: String(q.w) }), ...(q.mark === false && { mark: "false" }), ...(q.whole && { whole: "true" }), v: q.v })}`,
  /** An image copied in for the watermark. */
  addImage: (path: string) => request<WatermarkImage>("POST", "/api/watermarks", { path }),
  /** Why a frame didn't come: rejects with the engine's words (409 no_picture). */
  frameWhy: async (url: string): Promise<void> => void (await send("GET", url, undefined, LONG)),
  /** Save the 10 seconds from `t` with the same settings (a job, kind "render", target "test"). */
  test: (id: string, body: { for: VideoFor; clip_id?: string; t: number }) => request<Job>("POST", `${base(id)}/export/video/test`, body, LONG),
  addPreset: (name: string, recipe: Recipe) => request<OwnVideoPreset>("POST", "/api/export-presets", { name, recipe }),
  changePreset: (presetId: string, patch: { name?: string; recipe?: Recipe }) => request<OwnVideoPreset>("PATCH", `/api/export-presets/${seg(presetId)}`, patch),
  removePreset: (presetId: string) => request<{ ok: true }>("DELETE", `/api/export-presets/${seg(presetId)}`),
};

/** Connect an AI: the switch, its key, and what an AI changed in a project. */
export const aiApi = {
  get: () => request<AiConnection>("GET", "/api/ai"),
  turn: (on: boolean) => request<AiConnection>("PATCH", "/api/ai", { on }),
  /** the old key stops working at once */
  newKey: () => request<AiConnection>("POST", "/api/ai/key"),
  steps: (id: string) => request<AiStep[]>("GET", `${base(id)}/ai/steps`),
  move: (id: string, n: number, undo: boolean) => request<AiStep>("POST", `${base(id)}/ai/steps/${n}/${undo ? "undo" : "redo"}`),
};
