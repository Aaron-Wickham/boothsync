import { desktop } from "../lib/desktop";
import type {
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
  FramingState,
  Job,
  PeopleSamples,
  ExportSettings,
  ExportView,
  ClipsResult,
  ClipCrowd,
  Clip,
  ProjectDefaults,
  EditView,
  EngineEvent,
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
  SyncResult,
  EnvelopeResult,
  WaveformResult, SoundCloudStatus, Tracklist, EffectSetting as EffectSettingT } from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  detail: string;
  /** a refusal in plain words the UI can show as it is (a shot op the engine won't do); absent otherwise */
  reason?: string;

  constructor(status: number, code: string, detail = "", reason?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    if (reason) this.reason = reason;
  }
}

function describe(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Send one request; resolves with the response when it is ok, else throws the ApiError (network failures too). */
async function send(method: string, url: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(0, "network", e instanceof Error ? e.message : String(e));
  }
  if (!res.ok) {
    let data: Record<string, unknown> | null = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON error body */
    }
    const code = typeof data?.error === "string" ? data.error : `http_${res.status}`;
    // Engine errors carry `detail`, sometimes `path`; FastAPI validation errors carry a `detail` list.
    const detail = describe(data?.detail ?? data?.path ?? res.statusText);
    throw new ApiError(res.status, code, detail, typeof data?.reason === "string" ? data.reason : undefined);
  }
  return res;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await send(method, url, body);
  return (await res.json()) as T;
}

/** Like `request` for an answer with no body (204). */
async function requestVoid(method: string, url: string, body?: unknown): Promise<void> {
  await send(method, url, body);
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const seg = encodeURIComponent;

/** The five calls of an edit, bound to the set's edit or a clip's (`api.clipEdit`). */
export interface EditCalls {
  getEdit: () => Promise<EditView>;
  generateEdit: (body?: GenerateBody) => Promise<EditView>;
  patchEditSettings: (patch: EditSettingsPatch) => Promise<EditView>;
  patchShots: (ops: ShotOp[]) => Promise<EditView>;
  patchEffects: (patch: EffectSettingsPatch) => Promise<EditView>;
}

export const api = {
  health: () => request<Health>("GET", "/api/health"),

  listProjects: () => request<ProjectSummary[]>("GET", "/api/projects"),
  createProject: (name: string, folder?: string) =>
    request<Project>("POST", "/api/projects", folder ? { name, folder } : { name }),
  getProject: (id: string) => request<Project>("GET", base(id)),
  /** the display name only: the project's folder on disk keeps its name */
  renameProject: (id: string, name: string) => request<Project>("PATCH", base(id), { name }),
  projectJobs: (id: string) => request<Job[]>("GET", `${base(id)}/jobs`),
  setMaster: (id: string, path: string) => request<Project>("PUT", `${base(id)}/master`, { path }),
  /** pasted text, or a SoundCloud playlist link (in `text` or `url`) */
  setTracklist: (id: string, body: { text?: string; url?: string }) => request<Tracklist>("PUT", `${base(id)}/tracklist`, body),
  clearTracklist: (id: string) => request<{ ok: true }>("DELETE", `${base(id)}/tracklist`),
  /** what new projects start from (Settings) */
  getDefaults: () => request<ProjectDefaults>("GET", "/api/defaults"),
  patchDefaults: (patch: Partial<Pick<ProjectDefaults, "energy" | "plan">> & { motion?: EffectSettingT }) => request<ProjectDefaults>("PATCH", "/api/defaults", patch),
  /** a dropped track file's bytes, kept in the project's tracks/ folder; its path for addTrackFiles */
  uploadTrackFile: async (id: string, file: File): Promise<{ path: string }> => {
    let res: Response;
    try {
      res = await fetch(`${base(id)}/tracklist/upload?name=${encodeURIComponent(file.name)}`, { method: "PUT", body: file });
    } catch (e) {
      throw new ApiError(0, "network", e instanceof Error ? e.message : String(e));
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      throw new ApiError(res.status, typeof data?.error === "string" ? data.error : `http_${res.status}`, typeof data?.detail === "string" ? data.detail : res.statusText);
    }
    return (await res.json()) as { path: string };
  },
  /** find the user's own track files in the set (a job) */
  addTrackFiles: (id: string, paths: string[]) => request<Job>("POST", `${base(id)}/tracklist/files`, { paths }),
  /** the user's own SoundCloud API key (Artist Pro): whether one is set; the secret never comes back */
  soundcloudStatus: () => request<SoundCloudStatus>("GET", "/api/soundcloud"),
  connectSoundcloud: (client_id: string, client_secret: string) => request<SoundCloudStatus>("PUT", "/api/soundcloud", { client_id, client_secret }),
  disconnectSoundcloud: () => request<SoundCloudStatus>("DELETE", "/api/soundcloud"),
  /** what a dropped set folder holds, sorted (nothing is changed) */
  sortFolder: (id: string, path: string) => request<FolderPlan>("POST", `${base(id)}/sort-folder`, { path }),
  addCamera: (id: string, label?: string) => request<Camera>("POST", `${base(id)}/cameras`, label ? { label } : {}),
  patchCamera: (id: string, camId: string, patch: CameraPatch) =>
    request<Camera>("PATCH", `${base(id)}/cameras/${seg(camId)}`, patch),
  deleteCamera: (id: string, camId: string) => request<{ ok: true }>("DELETE", `${base(id)}/cameras/${seg(camId)}`),
  importFiles: (id: string, camId: string, paths: string[]) =>
    request<Job>("POST", `${base(id)}/cameras/${seg(camId)}/files`, { paths }),
  patchSettings: (id: string, patch: ProjectSettingsPatch) => request<Project>("PATCH", `${base(id)}/settings`, patch),

  setColor: (id: string, recId: string, profile: ColorProfile | null) =>
    request<Recording>("PUT", `${base(id)}/recordings/${seg(recId)}/color`, { profile }),
  deleteRecording: (id: string, recId: string) => request<{ ok: true }>("DELETE", `${base(id)}/recordings/${seg(recId)}`),
  processRecording: (id: string, recId: string) => request<Job[]>("POST", `${base(id)}/recordings/${seg(recId)}/process`),
  cancelJob: (jobId: string) => request<Job>("POST", `/api/jobs/${seg(jobId)}/cancel`),
  retryJob: (jobId: string) => request<Job>("POST", `/api/jobs/${seg(jobId)}/retry`),
  acceptSync: (id: string, recId: string) => request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/accept`),
  unacceptSync: (id: string, recId: string) => request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/unaccept`),
  resyncOne: (id: string, recId: string) => request<Job>("POST", `${base(id)}/sync/${seg(recId)}`),
  resync: (id: string) => request<Job[]>("POST", `${base(id)}/sync`),
  nudge: (id: string, recId: string, deltaS: number) =>
    request<SyncResult>("POST", `${base(id)}/sync/${seg(recId)}/nudge`, { delta_s: deltaS }),
  setManualOffset: (id: string, recId: string, offsetS: number) =>
    request<SyncResult>("PUT", `${base(id)}/sync/${seg(recId)}`, { offset_s: offsetS }),

  /** Media URLs are used directly as <video>/<audio> src; the engine serves HTTP Range. */
  proxyUrl: (id: string, recId: string) => `${base(id)}/proxies/${seg(recId)}`,
  /** A JPEG of recording time `t` (s): the frame a held_frame cut shows. */
  stillUrl: (id: string, recId: string, t: number) => `${base(id)}/proxies/${seg(recId)}/still?${new URLSearchParams({ t: t.toFixed(3) })}`,
  masterUrl: (id: string) => `${base(id)}/master`,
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
  reanalyze: (id: string) => request<Job>("POST", `${base(id)}/analysis`),
  /** Apply override ops, all or nothing; answers with the new analysis view. 400 invalid_op, 409 stale / no_analysis. */
  patchOverrides: (id: string, ops: OverrideOp[]) => request<AnalysisView>("PATCH", `${base(id)}/analysis/overrides`, { ops }),
  deleteStems: (id: string) => request<{ deleted: boolean; freed_bytes: number }>("DELETE", `${base(id)}/analysis/stems`),

  /** The generated edit with its status (GET also queues the footage checks). 409s: none. */
  getEdit: (id: string) => request<EditView>("GET", `${base(id)}/edit`),
  /** Generate, re-roll (all or a range) or Update edit (keep_seed). 409 no_analysis / no_synced_camera / no_edit. */
  generateEdit: (id: string, body: GenerateBody = {}) => request<EditView>("POST", `${base(id)}/edit/generate`, body),
  /** Save settings; an existing edit is regenerated with the same seed. 400 invalid_settings. */
  patchEditSettings: (id: string, patch: EditSettingsPatch) => request<EditView>("PATCH", `${base(id)}/edit/settings`, patch),
  /** Shot ops, all or nothing. 400 invalid_op (with index), 409 no_edit / edit_unreadable. */
  patchShots: (id: string, ops: ShotOp[]) => request<EditView>("PATCH", `${base(id)}/edit/shots`, { ops }),
  /** Save effect settings (any kinds; `parts` replaces the list) and re-place the edit's effects; the cut is untouched. 400 invalid_body. */
  patchEffects: (id: string, patch: EffectSettingsPatch) => request<EditView>("PATCH", `${base(id)}/edit/effects`, patch),
  /**
   * A clip's own edit: the same calls and answers as the set's (plus `clip` in the view). Generate takes
   * `copy`; shot ops add set_span and set_framing. 404 unknown_clip; 409 edit_stale when the clip's
   * range moved since its edit was made (only restore and set_span then).
   */
  clipEdit: (id: string, clipId: string): EditCalls => {
    const url = `${base(id)}/clips/${seg(clipId)}/edit`;
    return {
      getEdit: () => request<EditView>("GET", url),
      generateEdit: (body: GenerateBody = {}) => request<EditView>("POST", `${url}/generate`, body),
      patchEditSettings: (patch: EditSettingsPatch) => request<EditView>("PATCH", `${url}/settings`, patch),
      patchShots: (ops: ShotOp[]) => request<EditView>("PATCH", `${url}/shots`, { ops }),
      patchEffects: (patch: EffectSettingsPatch) => request<EditView>("PATCH", `${url}/effects`, patch),
    };
  },
  /** Save this project's Energy and effect settings as what new projects start from. */
  saveDefaultsFromProject: (id: string) => request<ProjectDefaults>("POST", `/api/defaults/from-project/${seg(id)}`),

  /** The clip bank, sorted by start. */
  getClips: (id: string) => request<{ clips: Clip[]; crowd?: ClipCrowd }>("GET", `${base(id)}/clips`),
  /** The crowd sound every clip gets. */
  patchClipCrowd: (id: string, patch: Partial<ClipCrowd>) => request<ClipCrowd>("PATCH", `${base(id)}/clips/crowd`, patch),
  /** Clip ops, all or nothing. 400 invalid_op (with index), 409 no_analysis for add_drop / add_span. */
  patchClips: (id: string, ops: ClipOp[]) => request<ClipsResult>("PATCH", `${base(id)}/clips`, { ops }),

  /** The Premiere export: its settings, what they come to, and whether it can run. */
  getExport: (id: string) => request<ExportView>("GET", `${base(id)}/export`),
  /** Matched camera colour: switch it, or choose the reference camera. Answers the export view. */
  patchColour: (id: string, patch: { on?: boolean; reference_id?: string | null }) => request<ExportView>("PATCH", `${base(id)}/export/colour`, patch),
  /** Partial settings. 400 invalid_body / no_sound. Answers with the new view. */
  patchExport: (id: string, patch: Partial<ExportSettings>) => request<ExportView>("PATCH", `${base(id)}/export/settings`, patch),
  /** Write the Premiere project. 409 no_edit / edit_stale / no_analysis / master_offline / music_too_short. */
  exportPremiere: (id: string) => request<ExportResult>("POST", `${base(id)}/export/premiere`),
  /**
   * One vertical sequence per clip, all in one file. Clips that can't go (length, stale edit) are
   * `skipped` with a reason. 400 invalid_body; 404 unknown_clip; 409 no_analysis / no_synced_camera /
   * master_offline / nothing_to_export.
   */
  exportClips: (id: string, ids: string[] | "all") => request<ClipsExportResult>("POST", `${base(id)}/export/clips`, { ids }),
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
    request<{ jobs: Job[]; no_proxy: string[] }>("POST", `${base(id)}/framing/${seg(cameraId)}/find-people`),
  /** The people seen in a recording's proxy (what a Follow path is computed from). 404 no_people. */
  peopleSamples: (id: string, recId: string) => request<PeopleSamples>("GET", `${base(id)}/people/${seg(recId)}`),

  /** Native macOS picker run by the engine. Resolves with no paths when cancelled. */
  pick: (kind: PickKind): Promise<PickResult> => desktop()?.pick(kind) ?? request<PickResult>("POST", "/api/system/pick", { kind }),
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
      try {
        onEvent(JSON.parse(String(m.data)) as EngineEvent);
      } catch {
        /* ignore malformed frames */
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
