import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Camera, CameraPatch, Job, Motion, PickKind, Project, Role } from "../api/types";
import { describeError, plainImportError } from "../lib/errors";
import { MOTIONS, roleOptions } from "../lib/cameraOptions";
import { latestJob } from "../lib/jobs";
import type { WarningEnv } from "../lib/mediaWarnings";
import { formatDuration } from "../lib/timecode";
import ConfirmDialog from "./ConfirmDialog";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { Segmented } from "../ui/Segmented";
import { isFailedRecording } from "../lib/readiness";
import JobProgress from "./JobProgress";
import PathInput from "./PathInput";
import RecordingRow from "./RecordingRow";


/** One frame of the camera's footage, once a recording has a proxy. */
export function CamPicture({ project, camera }: { project: Project; camera: Camera }) {
  const ready = camera.recordings.filter((r) => r.proxy_path);
  // changes when the footage does, so the browser asks again
  const v = ready.map((r) => r.id).join(".");
  const [broken, setBroken] = useState<string | null>(null);
  // the picture that has arrived (by its version): until then a soft shimmer says it's coming
  const [loaded, setLoaded] = useState<string | null>(null);
  const show = ready.length > 0 && broken !== v;
  return (
    <div className={`cam-pic${show ? "" : " none"}${show && loaded !== v ? " pic-loading" : ""}`} aria-hidden="true">
      {show && <img src={`/api/projects/${project.id}/cameras/${camera.id}/thumb?v=${v}`} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(v)} onError={() => setBroken(v)} />}
    </div>
  );
}

const MOTION_SHORT: Record<string, string> = { fixed: "Fixed", mobile: "Handheld", gimbal: "Gimbal" };
const MOTION_TIPS: Record<string, string> = {
  fixed: "On a tripod or stand",
  mobile: "Held or moving: MultiCut is gentler with shaky footage",
  gimbal: "On a gimbal or stabilised",
};

/** The camera's state in a few words, for its card: what needs the DJ first, then what is running. */
function cameraStatus(project: Project, camera: Camera, jobs: Job[], importing: boolean): { label: string; tone: "ok" | "review" | "running" | "muted" | "failed" } {
  const recs = camera.recordings;
  if (importing) return { label: "Reading files", tone: "running" };
  if (!recs.length) return { label: "No footage", tone: "muted" };
  if (recs.some((r) => isFailedRecording(r, jobs))) return { label: "Needs attention", tone: "failed" };
  if (recs.every((r) => r.offline)) return { label: "Offline", tone: "muted" };
  const st = recs.map((r) => project.sync[r.id]?.status ?? "pending");
  if (st.some((x) => x === "needs_review" || x === "manual_required")) return { label: "Needs a listen", tone: "review" };
  if (recs.some((r) => !r.proxy_path && !r.offline)) return { label: "Making proxy", tone: "running" };
  if (st.some((x) => x === "pending")) return { label: "Syncing", tone: "running" };
  return { label: "Synced", tone: "ok" };
}

/** The role tag on the camera's picture: a palette of roles, not a list. */
function RolePicker({ value, roles, disabled, onPick, onNew, tagRef: ref }: { value: string; roles: [string, string][]; disabled: boolean; onPick: (v: string) => void; onNew: () => void; tagRef: RefObject<HTMLButtonElement | null> }) {
  const [show, setShow] = useState(false);
  const label = roles.find(([v]) => v === value)?.[1] ?? value;
  return (
    <>
      <button ref={ref} type="button" className="cam-role-tag" aria-label={`Role: ${label}`} aria-expanded={show} disabled={disabled} onClick={() => setShow((o) => !o)}>
        {label}
      </button>
      <Popover anchorRef={ref} open={show} onClose={() => setShow(false)} label="Camera role">
        <div className="role-palette">
          {roles.map(([v, l]) => (
            <button
              key={v}
              type="button"
              className="btn role-tile"
              aria-pressed={v === value}
              onClick={() => {
                setShow(false);
                if (v !== value) onPick(v);
              }}
            >
              {l}
            </button>
          ))}
          <button
            type="button"
            className="btn ghost role-tile"
            onClick={() => {
              setShow(false);
              onNew();
            }}
          >
            + New role
          </button>
        </div>
      </Popover>
    </>
  );
}

interface Props {
  project: Project;
  camera: Camera;
  jobs: Job[];
  jobEta: Record<string, number>;
  env?: WarningEnv;
  readOnly: boolean;
  /** Open the label editor (set for a camera that was just added). */
  autoEdit: boolean;
  onEditStarted: () => void;
  checkingLut: boolean;
  onCheckLut: () => void;
  onChanged: () => Promise<unknown>;
  upsertJob: (job: Job) => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default function CameraCard({ project, camera, jobs, jobEta, env, readOnly, autoEdit, onEditStarted, checkingLut, onCheckLut, onChanged, upsertJob }: Props) {
  const labelId = useId();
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
  /** recordings, motion and file details: folded away until asked for (or a recording needs attention) */
  const [open, setOpen] = useState(false);
  const roleDone = useRef(false);
  /** the role tag: focus comes back to it when the New role input closes */
  const roleSelectRef = useRef<HTMLButtonElement>(null);
  const refocusRole = useRef(false);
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
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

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

  async function save(patch: CameraPatch, what: string) {
    setSaveError(null);
    setPending((p) => ({ ...p, ...patch }));
    try {
      await api.patchCamera(project.id, camera.id, patch);
      await onChanged();
    } catch (e) {
      setSaveError(`Couldn't save the ${what}. ${describeError(e, "")}`.trim());
    } finally {
      setPending((p) => {
        const next = { ...p };
        for (const k of Object.keys(patch) as (keyof CameraPatch)[]) delete next[k];
        return next;
      });
    }
  }

  function commitLabel(keepFocus = false) {
    finished.current = true;
    refocus.current = keepFocus;
    setEditing(false);
    const v = draft.trim();
    if (v && v !== view.label) void save({ label: v }, "name");
  }

  useEffect(() => {
    if (newRole === null && refocusRole.current) {
      refocusRole.current = false;
      roleSelectRef.current?.focus();
    }
  }, [newRole]);

  useEffect(() => {
    if (!pathOpen && refocusPaste.current) {
      refocusPaste.current = false;
      focusActions(); // the field came from the ⋯ menu: focus goes back to it
    }
  }, [pathOpen]);

  function commitRole(keep: boolean, refocus = true) {
    roleDone.current = true;
    refocusRole.current = refocus;
    const v = (newRole ?? "").trim();
    setNewRole(null);
    if (keep && v && v !== view.role) void save({ role: v }, "role");
  }

  async function startImport(paths: string[]) {
    lastPaths.current = paths;
    upsertJob(await api.importFiles(project.id, camera.id, paths));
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
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await api.deleteCamera(project.id, camera.id);
      await onChanged();
    } catch (e) {
      setRemoveError(describeError(e, "Couldn't remove the camera. Try again."));
      setRemoveBusy(false);
    }
  }

  const roles = roleOptions(project);
  const recs = camera.recordings;
  const total = recs.reduce((s, r) => s + r.duration_s, 0);
  const importJob = latestJob(jobs, "import", camera.id);
  const importing = importJob?.status === "queued" || importJob?.status === "running";
  const liveIds = new Set([camera.id, ...recs.map((r) => r.id)]);
  const liveJobs = jobs.filter((j) => (j.status === "queued" || j.status === "running") && j.target !== null && liveIds.has(j.target)).length;
  const importFailed = importJob?.status === "failed" ? importJob : null;
  // the camera's only import failed: one short line and its ways forward, not the whole add form
  const brokenOnly = !!importFailed && recs.length === 0 && !importing;
  const pickBtn = (kind: PickKind, idle: string) => (
    <button type="button" className="btn" disabled={readOnly || picking !== null} onClick={() => void pickAndImport(kind)}>
      {picking === kind ? "Waiting for Finder…" : idle}
    </button>
  );

  const recStatus = cameraStatus(project, camera, jobs, importing);
  // a recording that needs the DJ (or is still on its way) shows itself; a camera that is all fine stays folded
  const attention = recs.some((r) => {
    const st = project.sync[r.id]?.status ?? "pending";
    const busy = jobs.some((j) => j.target === r.id && (j.status === "queued" || j.status === "running"));
    return r.offline || !r.proxy_path || r.warnings.length > 0 || busy || isFailedRecording(r, jobs) || !(st === "ok" || st === "manual");
  });
  const showRecs = open || recs.length === 0 || attention;
  const menuItems: MenuItem[] = [
    { label: "Add files…", disabled: picking !== null, onSelect: () => void pickAndImport("files") },
    { label: "Add folder…", disabled: picking !== null, onSelect: () => void pickAndImport("folder") },
    { label: "Paste a path…", onSelect: () => setPathOpen(true) },
    ...(recs.length && !attention ? [{ label: open ? "Hide details" : "Details", onSelect: () => setOpen((o) => !o), divider: true }] : []),
    { label: "Remove camera", danger: true, divider: true, onSelect: () => setRemoving(true) },
  ];

  return (
    <section ref={cardRef} className="panel cam-card" aria-labelledby={labelId}>
      <div className="cam-pic-wrap">
        <CamPicture project={project} camera={camera} />
        {newRole === null ? (
          <RolePicker
            value={view.role}
            roles={roles}
            disabled={readOnly}
            tagRef={roleSelectRef}
            onPick={(v) => void save({ role: v as Role }, "role")}
            onNew={() => {
              roleDone.current = false;
              setNewRole("");
            }}
          />
        ) : (
          <input
            className="input cam-role-input cam-role-new"
            aria-label="Role name"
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
      <div className="cam-foot">
        {editing ? (
          <input
            className="input cam-label-input"
            aria-label="Camera name"
            autoFocus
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
            <button ref={renameRef} type="button" className="btn ghost cam-rename" aria-label={`Rename ${view.label}`} disabled={readOnly} onClick={startEdit}>
              ✎
            </button>
          </>
        )}
        {editing && (
          <span id={labelId} className="sr-only">
            {view.label}
          </span>
        )}
        {recs.length > 0 && <span className="mono muted">{formatDuration(total)}</span>}
        <span className="grow" />
        <span className={`cam-status tone-${recStatus.tone}`}>
          <span className="dot" aria-hidden="true" />
          {recStatus.label}
        </span>
        <MenuButton label={`Actions for ${view.label}`} trigger="⋯" triggerClass="btn ghost" disabled={readOnly} items={menuItems} />
      </div>
      {saveError && (
        <p className="field-error cam-body" role="alert">
          {saveError}
        </p>
      )}
      {(showRecs || picking || pickError || pathOpen || importing || importFailed) && (
        <div className="cam-body stack">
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
            <div className="notice error stack-tight import-broken" role="alert">
              <div className="row wrap">
                <span className="grow">Couldn't read these files.</span>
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
              <details className="reason-why">
                <summary>Details</summary>
                <p>{plainImportError(importFailed.error, lastPaths.current.length > 0)}</p>
                {importFailed.error && <pre className="mono">{importFailed.error}</pre>}
              </details>
            </div>
          )}
          {importFailed && !brokenOnly && (
            <div className="notice error" role="alert">
              <div className="grow">
                <span>
                  {plainImportError(importFailed.error, lastPaths.current.length > 0)}
                  {lastPaths.current.length === 0 && " Add the files again."}
                </span>
                {importFailed.error && (
                  <details className="reason-why">
                    <summary>Details</summary>
                    <pre className="mono">{importFailed.error}</pre>
                  </details>
                )}
              </div>
              {lastPaths.current.length > 0 && (
                <button type="button" className="btn" disabled={readOnly} onClick={() => void retryImport()}>
                  Try again
                </button>
              )}
            </div>
          )}
          {showRecs && recs.length > 0 && (
            <>
              <div className="cam-motion">
                <Segmented
                  label="Motion"
                  size="sm"
                  value={view.motion}
                  disabled={readOnly}
                  options={MOTIONS.map(([v]) => ({ value: v, label: MOTION_SHORT[v] ?? v, title: MOTION_TIPS[v] }))}
                  onChange={(v) => void save({ motion: v as Motion }, "motion")}
                />
              </div>
              <ul className="rows recs">
                {recs.map((r) => (
                  <RecordingRow key={r.id} rec={r} project={project} jobs={jobs} jobEta={jobEta} env={env} readOnly={readOnly} checkingLut={checkingLut} onChanged={onChanged} upsertJob={upsertJob} onCheckLut={onCheckLut} onRemoved={focusActions} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${view.label}?`}
          confirmLabel="Remove camera"
          busyLabel="Removing…"
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void remove()}
          onCancel={() => setRemoving(false)}
        >
          {`Removes ${view.label}${recs.length ? ` and its ${plural(recs.length, "recording", "recordings")}` : ""} from this project. Your footage files and proxies on disk are not touched.${liveJobs ? ` Its ${liveJobs === 1 ? "1 running job stops." : `${liveJobs} running jobs stop.`}` : ""}`}
        </ConfirmDialog>
      )}
    </section>
  );
}
