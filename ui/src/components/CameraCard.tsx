import { useEffect, useId, useRef, useState } from "react";
import { Switch } from "../ui/Switch";
import { oddShape } from "../lib/cameraShape";
import { api } from "../api/client";
import { playsOriginal } from "../lib/originalPlayer";
import type { Camera, CameraPatch, Job, Motion, PickKind, Project, Role } from "../api/types";
import { describeError, plainImportError } from "../lib/errors";
import { MOTIONS, roleOptions } from "../lib/cameraOptions";
import { latestJob, runningPct } from "../lib/jobs";
import { specShort } from "../lib/mediaWarnings";
import { NAME_LIMIT } from "../lib/path";
import { cameraNameFromPaths, isDefaultCameraName } from "./cameraName";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { ChoiceTiles } from "../ui/ChoiceTiles";
import { Icon, type IconName } from "../ui/Icon";
import { Segmented } from "../ui/Segmented";
import { isFailedRecording } from "../lib/readiness";
import ErrorDetails from "./ErrorDetails";
import JobProgress from "./JobProgress";
import PathInput from "./PathInput";
import { Notice } from "../ui/Notice";
import { StatusDot, type DotKind } from "../ui/StatusDot";
import { CameraColourSetting } from "./CameraColour";
import type { ColourHook } from "../lib/colour";
import { useSettingSteps } from "../lib/settingSteps";
import { outAndBack } from "../lib/takeOut";
import RecordingRow from "./RecordingRow";


/** One frame of the camera's footage, once a recording has a proxy. */
export function CamPicture({ project, camera, colour = "" }: { project: Project; camera: Camera; /** changes when its previews are made again in other colour */ colour?: string }) {
  const ready = camera.recordings.filter((r) => r.proxy_path || playsOriginal(r));
  // changes when the footage does, so the browser asks again
  const v = ready.map((r) => r.id).join(".") + (colour && `:${colour}`);
  const [broken, setBroken] = useState<string | null>(null);
  // the picture that has arrived (by its version): until then a soft shimmer says it's coming
  const [loaded, setLoaded] = useState<string | null>(null);
  const show = ready.length > 0 && broken !== v;
  return (
    <div className={`cam-pic${show ? "" : " none"}${show && loaded !== v ? " pic-loading" : ""}`} aria-hidden="true">
      {!show && <Icon name="film" size={20} />}
      {show && <img src={`/api/projects/${project.id}/cameras/${camera.id}/thumb?v=${v}`} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(v)} onError={() => setBroken(v)} />}
    </div>
  );
}

const MOTION_SHORT: Record<string, string> = { fixed: "Fixed", mobile: "Handheld", gimbal: "Gimbal" };
const MOTION_TIPS: Record<string, string> = {
  fixed: "On a tripod or stand",
  mobile: "Held or moving: BoothSync is gentler with shaky footage",
  gimbal: "On a gimbal or stabilized",
};

/** The one thing that matters about this camera (or room sound) right now: what needs the DJ first, then what is running. */
export function cameraStatus(project: Project, camera: Camera, jobs: Job[], importing: boolean, room = false): { label: string; tone: "ok" | "review" | "running" | "muted" | "failed" } {
  const recs = camera.recordings;
  if (importing) return { label: "Reading files", tone: "running" };
  if (!recs.length) return { label: "No footage", tone: "muted" };
  if (recs.some((r) => isFailedRecording(r, jobs)))
    return { label: recs.some((r) => latestJob(jobs, "proxy", r.id)?.status === "failed") ? (room ? "Can't be read" : "Preview failed") : "Sync failed", tone: "failed" };
  if (recs.some((r) => r.offline)) return { label: recs.filter((r) => r.offline).length === 1 ? "File missing" : "Files missing", tone: "failed" };
  const live = (kind: "proxy" | "sync") => recs.map((r) => latestJob(jobs, kind, r.id)).filter((j) => j?.status === "running" || j?.status === "queued");
  const pct = (js: (Job | null | undefined)[], of: number) => runningPct((of - js.length + js.reduce((s, j) => s + (j?.progress ?? 0), 0)) / Math.max(1, of));
  const making = live("proxy");
  const unmade = recs.filter((r) => !r.proxy_path);
  if (making.some((j) => j?.status === "running")) return { label: `${room ? "Getting ready" : "Making preview"} ${pct(making, Math.max(making.length, unmade.length))}%`, tone: "running" };
  if (making.length || unmade.length) return { label: room ? "Waiting its turn" : "Preview waiting", tone: "muted" };
  const st = recs.map((r) => project.sync[r.id]?.status ?? "pending");
  if (st.some((x) => x === "manual_required")) return { label: "Needs lining up", tone: "review" };
  if (st.some((x) => x === "needs_review")) return { label: "Needs a look", tone: "review" };
  if (st.some((x) => x === "pending")) {
    if (!project.master_audio) return { label: "Waits for the music", tone: "muted" };
    return live("sync").length ? { label: "Syncing", tone: "running" } : { label: "Not synced", tone: "muted" };
  }
  return { label: "Ready", tone: "ok" };
}

export const TONE_DOT: Record<ReturnType<typeof cameraStatus>["tone"], DotKind> = { ok: "ok", review: "review", running: "running", failed: "failed", muted: "offline" };

const ROLE_ICONS: Record<string, IconName> = {
  wide: "roleWide",
  decks: "roleDecks",
  dj_face: "roleFace",
  crowd: "roleCrowd",
  booth: "roleBooth",
  behind_dj: "roleBehind",
  other: "roleOther",
};

/** Cameras whose role was picked by hand, per project, kept on this Mac: "Other" is only a role once chosen. */
const roleKey = (projectId: string) => `boothsync:roles-chosen:${projectId}`;
function chosenRoles(projectId: string): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(roleKey(projectId)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // storage blocked or unreadable: an "Other" camera just asks again
  }
}
function markRoleChosen(projectId: string, cameraId: string, chosen = true) {
  try {
    const others = chosenRoles(projectId).filter((x) => x !== cameraId);
    window.localStorage.setItem(roleKey(projectId), JSON.stringify(chosen ? [...others, cameraId] : others));
  } catch {
    /* storage blocked */
  }
}
/** A camera still on the engine's default "Other" that nobody picked a role for: its role is not set yet. */
export const roleUnset = (projectId: string, camera: Pick<Camera, "id" | "role">): boolean => camera.role === "other" && !chosenRoles(projectId).includes(camera.id);

export const ROLE_PROMPT = "Choose what this camera shows";

/**
 * What the camera shows, as chips on its row, always in view (the shot plans weight cameras by it).
 * Nothing is lit until a role is picked: the default "Other" is not a choice.
 */
function RoleTiles({ value, unset, roles, disabled, onPick, onNew }: { value: string; unset: boolean; roles: [string, string][]; disabled: boolean; onPick: (v: string) => void; onNew: () => void }) {
  const promptId = useId();
  return (
    <div className="cam-role">
      {unset && (
        <p id={promptId} className="muted cam-role-prompt">
          {ROLE_PROMPT}
        </p>
      )}
      <ChoiceTiles
        label="Camera role"
        className="chips"
        columns={1}
        value={unset ? null : value}
        onChange={onPick}
        disabled={disabled}
        describedBy={unset ? promptId : undefined}
        options={roles.map(([v, l]) => ({ value: v, label: l, icon: <Icon name={ROLE_ICONS[v] ?? "roleCustom"} /> }))}
      />
      <button type="button" className="btn ghost sm cam-role-add" disabled={disabled} onClick={onNew}>
        <Icon name="add" />
        New role
      </button>
    </div>
  );
}

interface Props {
  project: Project;
  camera: Camera;
  jobs: Job[];
  jobEta: Record<string, number>;
  /** how each camera was filmed (Details) */
  colour?: ColourHook;
  readOnly: boolean;
  /** Open the label editor (set for a camera that was just added). */
  autoEdit: boolean;
  onEditStarted: () => void;
  onChanged: () => Promise<unknown>;
  upsertJob: (job: Job) => void;
}


export default function CameraCard({ project, camera, jobs, jobEta, colour, readOnly, autoEdit, onEditStarted, onChanged, upsertJob }: Props) {
  const labelId = useId();
  const detailsId = useId();
  const [pending, setPending] = useState<CameraPatch>({});
  const view = { ...camera, ...pending };
  const [saveError, setSaveError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const finished = useRef(false);
  const refocus = useRef(false);
  const renameRef = useRef<HTMLButtonElement>(null);

  const [newRole, setNewRole] = useState<string | null>(null);
  const [pathOpen, setPathOpen] = useState(false);
  /** Files, frame rate, colour, sound, sync: folded away until asked for. What needs the DJ shows without it. */
  const [open, setOpen] = useState(false);
  const roleDone = useRef(false);
  const filmed = colour?.view?.cameras.find((c) => c.camera_id === camera.id && camera.recordings.length > 0) ?? null;
  /** focus comes back to the role tiles when the New role input closes */
  const refocusRole = useRef(false);
  // "Other" counts as a role only once it was picked here (the engine starts every camera on it)
  const unsetRole = roleUnset(project.id, view);
  const chooseRole = (v: string) => {
    if (v !== view.role || unsetRole) void save({ role: v as Role }, "role", `${view.label} role`);
  };
  const cardRef = useRef<HTMLElement>(null);
  /** After a recording is removed its row is gone: focus this camera's ⋯ button. */
  const focusActions = () => {
    const name = `Actions for ${view.label}`;
    [...(cardRef.current?.querySelectorAll<HTMLButtonElement>("button[aria-label]") ?? [])].find((b) => b.getAttribute("aria-label") === name)?.focus();
  };
  const refocusPaste = useRef(false);

  const [picking, setPicking] = useState<PickKind | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const lastPaths = useRef<string[]>([]);

  const [removing, setRemoving] = useState(false);

  const startEdit = () => {
    if (readOnly) return;
    finished.current = false;
    setDraft(view.label);
    setEditing(true);
  };

  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      renameRef.current?.focus();
    }
  }, [editing]);

  useEffect(() => {
    if (!autoEdit) return;
    finished.current = false;
    setDraft(camera.label);
    setEditing(true);
    onEditStarted();
  }, [autoEdit, camera.label, onEditStarted]);

  const steps = useSettingSteps();
  const live = useRef(camera);
  live.current = camera;
  /** `step`: its name in Undo; without one it can't be taken back (a name the footage gave, not a person). */
  async function save(patch: CameraPatch, what: string, step?: string) {
    const keys = Object.keys(patch) as (keyof CameraPatch)[];
    const known = patch.role === camera.role; // "Other" picked: the engine has it, only the choosing is new
    const send = async (to: CameraPatch, chosen = true) => {
      setPending((p) => ({ ...p, ...to }));
      if (to.role) markRoleChosen(project.id, camera.id, chosen);
      try {
        if (!known) await api.patchCamera(project.id, camera.id, to);
        await onChanged().catch(() => undefined); // saved: the next refetch catches up
        return true;
      } finally {
        setPending((p) => {
          const next = { ...p };
          for (const k of keys) delete next[k];
          return next;
        });
      }
    };
    setSaveError(null);
    setPending((p) => ({ ...p, ...patch }));
    const wasChosen = !roleUnset(project.id, live.current);
    try {
      if (!step) await send(patch);
      else
        await steps.change(step, async () => {
          const was = Object.fromEntries(keys.map((k) => [k, live.current[k] ?? null])) as CameraPatch; // now: an undo pressed just before has landed
          await send(patch);
          return { undo: () => send(was, wasChosen), redo: () => send(patch) };
        });
    } catch (e) {
      if (patch.role && !wasChosen) markRoleChosen(project.id, camera.id, false);
      setSaveError(`Couldn't save the ${what}. ${describeError(e, "Try again.")}`.trim());
    }
  }

  function commitLabel(keepFocus = false) {
    finished.current = true;
    refocus.current = keepFocus;
    setEditing(false);
    const v = draft.trim();
    if (v && v !== view.label) void save({ label: v }, "name", `Rename to ${v}`);
  }

  useEffect(() => {
    if (newRole === null && refocusRole.current) {
      refocusRole.current = false;
      (cardRef.current?.querySelector<HTMLElement>('.cam-role [role="radio"][tabindex="0"]') ?? cardRef.current?.querySelector<HTMLElement>(".cam-role-add"))?.focus();
    }
  }, [newRole]);

  useEffect(() => {
    if (!pathOpen && refocusPaste.current) {
      refocusPaste.current = false;
      focusActions(); // the field came from the ⋯ menu: focus goes back to it
    }
    // focusActions reads the card's ref and its name at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathOpen]);

  function commitRole(keep: boolean, refocus = true) {
    roleDone.current = true;
    refocusRole.current = refocus;
    const v = (newRole ?? "").trim();
    setNewRole(null);
    if (keep && v) chooseRole(v);
  }

  async function startImport(paths: string[]) {
    lastPaths.current = paths;
    // a camera nobody named yet takes its footage's folder name ("GOPRO 2"), not "Cam 1"
    const name = isDefaultCameraName(view.label) && camera.recordings.length === 0 && !editing ? cameraNameFromPaths(paths) : null;
    const plain = view.label;
    const rename = async (label: string) => {
      if (name && name !== plain) await api.patchCamera(project.id, camera.id, { label }).catch(() => undefined);
    };
    await steps.change(`Add files to ${name ?? plain}`, async () => {
      let job = "";
      const send = async () => {
        const started = await api.importFiles(project.id, camera.id, paths);
        job = started.id;
        upsertJob(started);
      };
      await send();
      const step = outAndBack(project.id, async () => (await api.undoImport(project.id, job)).removed, onChanged, { again: send });
      return { undo: () => rename(plain).then(step.out), redo: () => rename(name ?? plain).then(step.back) };
    });
    if (name && name !== plain) void save({ label: name }, "name");
  }

  async function pickAndImport(kind: PickKind) {
    setPickError(null);
    setPicking(kind);
    try {
      const { paths } = await api.pick(kind);
      if (paths.length) await startImport(paths);
    } catch (e) {
      setPickError(describeError(e, "Couldn't open the picker. Try again."));
    } finally {
      setPicking(null);
    }
  }

  async function retryImport() {
    setPickError(null);
    try {
      await startImport(lastPaths.current);
    } catch (e) {
      setPickError(describeError(e, "Couldn't start the import. Try again."));
    }
  }

  async function remove() {
    setRemoving(true);
    setSaveError(null);
    // its row goes with it: the keyboard goes on from the next one's ⋯
    const cards = [...document.querySelectorAll<HTMLElement>(".cam-card")];
    const at = cards.indexOf(cardRef.current!);
    const next = cards[at + 1] ?? cards[at - 1];
    const { out, back } = outAndBack(project.id, async () => [(await api.deleteCamera(project.id, camera.id)).removed], onChanged);
    try {
      await steps.change(`Remove ${view.label}`, async () => ((await out()) ? { undo: back, redo: out, said: `Removed ${view.label}` } : null));
      next?.querySelector<HTMLElement>('[aria-label^="Actions for"]')?.focus();
    } catch (e) {
      setSaveError(describeError(e, "Couldn't remove the camera. Try again."));
    } finally {
      setRemoving(false);
    }
  }

  const roles = roleOptions(project);
  const odd = oddShape(project, camera);
  const recs = camera.recordings;
  const importJob = latestJob(jobs, "import", camera.id);
  const importing = importJob?.status === "queued" || importJob?.status === "running";
  const importFailed = importJob?.status === "failed" ? importJob : null;
  // the camera's only import failed: one short line and its ways forward, not the whole add form
  const brokenOnly = !!importFailed && recs.length === 0 && !importing;
  const pickBtn = (kind: PickKind, idle: string) => (
    <button type="button" className="btn" disabled={readOnly || picking !== null} onClick={() => void pickAndImport(kind)}>
      {picking === kind ? "Waiting for Finder…" : idle}
    </button>
  );

  const recStatus = cameraStatus(project, camera, jobs, importing);
  const menuItems: MenuItem[] = [
    { label: "Add files…", disabled: picking !== null, onSelect: () => void pickAndImport("files") },
    { label: "Add folder…", disabled: picking !== null, onSelect: () => void pickAndImport("folder") },
    { label: "Paste a path…", onSelect: () => setPathOpen(true) },
    { label: "Remove camera", danger: true, divider: true, disabled: removing, onSelect: () => void remove() },
  ];

  return (
    <section ref={cardRef} className="panel cam-card" aria-labelledby={labelId}>
      <div className="cam-pic-wrap">
        <CamPicture project={project} camera={camera} colour={filmed ? `${filmed.profile}-${filmed.own_file}-${filmed.stale}` : ""} />
      </div>
      <div className="cam-main">
      <div className="cam-foot">
        {editing ? (
          <input
            className="input cam-label-input"
            aria-label="Camera name"
            autoFocus
            maxLength={NAME_LIMIT}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitLabel(true);
              } else if (e.key === "Escape") {
                e.stopPropagation();
                finished.current = true;
                refocus.current = true;
                setEditing(false);
              }
            }}
            onBlur={() => !finished.current && commitLabel()}
          />
        ) : (
          <>
            <h2 id={labelId} className="cam-label" title={view.label}>
              {view.label}
            </h2>
            <button ref={renameRef} type="button" className="btn ghost icon-btn sm cam-rename" aria-label={`Rename ${view.label}`} disabled={readOnly} onClick={startEdit}>
              <Icon name="rename" />
            </button>
          </>
        )}
        {editing && (
          <span id={labelId} className="sr-only">
            {view.label}
          </span>
        )}
        <span className="grow" />
        {recs.length > 0 && <span className="t-label muted cam-spec">{specShort(recs)}</span>}
        <span className={`cam-status tone-${recStatus.tone}`}>
          <StatusDot kind={TONE_DOT[recStatus.tone]} />
          {recStatus.label}
        </span>
        <MenuButton label={`Actions for ${view.label}`} trigger="more" triggerClass="btn ghost" disabled={readOnly} items={menuItems} />
      </div>
      <div className="cam-role-body">
        {newRole === null ? (
          <RoleTiles
            value={view.role}
            unset={unsetRole}
            roles={roles}
            disabled={readOnly}
            onPick={chooseRole}
            onNew={() => {
              roleDone.current = false;
              setNewRole("");
            }}
          />
        ) : (
          <input
            className="input cam-role-input"
            aria-label="Role name"
            placeholder="Balcony, Stage left…"
            maxLength={40}
            autoFocus
            value={newRole}
            onChange={(e) => setNewRole(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitRole(true);
              } else if (e.key === "Escape") {
                e.stopPropagation();
                commitRole(false);
              }
            }}
            onBlur={() => !roleDone.current && commitRole(true, false)}
          />
        )}
      </div>
      <div className="cam-held">
        <Segmented
          label="How it's held"
          size="sm"
          value={view.motion}
          disabled={readOnly}
          options={MOTIONS.map(([v]) => ({ value: v, label: MOTION_SHORT[v] ?? v, title: MOTION_TIPS[v] }))}
          onChange={(v) => void save({ motion: v as Motion }, "way it's held", `How ${view.label} is held`)}
        />
        <span className="grow" />
        {recs.length > 0 && (
          <button type="button" className="btn ghost sm cam-details-btn" aria-expanded={open} aria-controls={detailsId} aria-label={`Details for ${view.label}`} onClick={() => setOpen((o) => !o)}>
            Details
            <span className="disclosure-glyph">
              <Icon name="chevronRight" />
            </span>
          </button>
        )}
      </div>
      {odd && (
        <div className="cam-full-set stack-tight">
          <Switch label="Use in the full set" checked={view.full_set === true} disabled={readOnly} onChange={() => void save({ full_set: view.full_set !== true }, "full set switch", `${view.label} in the full set`)} />
          {view.full_set !== true && <p className="muted hint">Its shape doesn't fit the set. Clips still use it.</p>}
        </div>
      )}
      {saveError && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}
      {(recs.length === 0 || picking || pickError || pathOpen || importing || importFailed) && (
        <div className="cam-add-footage stack">
          {picking && <p className="hint">The Finder picker may be behind this window.</p>}
          {pickError && (
            <p className="field-error" role="alert">
              {pickError}
            </p>
          )}
          {recs.length === 0 && !importing && !brokenOnly && (
            <div className="row">
              {pickBtn("files", "Add files…")}
              {pickBtn("folder", "Add folder…")}
            </div>
          )}
          {(pathOpen || (recs.length === 0 && !importing && !brokenOnly)) && (
            <PathInput
              label={`Path for ${view.label}`}
              placeholder="/Volumes/… paste a path to a file or folder"
              disabled={readOnly}
              autoFocus={pathOpen}
              onCancel={
                recs.length > 0 || brokenOnly
                  ? () => {
                      refocusPaste.current = true;
                      setPathOpen(false);
                    }
                  : undefined
              }
              onSubmit={async (p) => {
                await startImport([p]);
                if (recs.length > 0) {
                  refocusPaste.current = true;
                  setPathOpen(false);
                }
              }}
            />
          )}
          {importing && importJob && (
            <JobProgress job={{ ...importJob, message: importJob.message || "Reading files…" }} label={`Import for ${view.label}`} />
          )}
          {brokenOnly && importFailed && (
            <Notice tone="error" role="alert">
              <p>{importFailed.error_code && importFailed.error_code !== "unreadable" ? plainImportError(importFailed) : "Couldn't read these files."}</p>
              <div className="row wrap">
                {lastPaths.current.length > 0 && (
                  <button type="button" className="btn" disabled={readOnly} onClick={() => void retryImport()}>
                    Try again
                  </button>
                )}
                {pickBtn("files", "Choose other files…")}
                {!pathOpen && (
                  <button type="button" className="btn ghost" disabled={readOnly} onClick={() => setPathOpen(true)}>
                    Paste a path
                  </button>
                )}
              </div>
              {importFailed.error && <ErrorDetails raw={importFailed.error} />}
            </Notice>
          )}
          {importFailed && !brokenOnly && (
            <Notice
              tone="error"
              role="alert"
              action={lastPaths.current.length > 0 ? { label: "Try again", disabled: readOnly, onClick: () => void retryImport() } : undefined}
            >
              <p>
                {plainImportError(importFailed, lastPaths.current.length > 0)}
                {lastPaths.current.length === 0 && " Add the files again."}
              </p>
              {importFailed.error && <ErrorDetails raw={importFailed.error} />}
            </Notice>
          )}
        </div>
      )}
      </div>
      {colour && filmed && (open || filmed.found || filmed.stale || filmed.ask || filmed.file_clips) && (
        <div className="cam-recs">
          <CameraColourSetting projectId={project.id} state={filmed} label={view.label} colour={colour} readOnly={readOnly} closed={!open} recs={recs} />
        </div>
      )}
      {recs.length > 0 && (
        <ul id={detailsId} className="cam-recs plain" data-open={open || undefined}>
          {recs.map((r) => (
            <RecordingRow key={r.id} rec={r} project={project} jobs={jobs} jobEta={jobEta} readOnly={readOnly} open={open} onChanged={onChanged} upsertJob={upsertJob} onRemoved={focusActions} />
          ))}
        </ul>
      )}
    </section>
  );
}
