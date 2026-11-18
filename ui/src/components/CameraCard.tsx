import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Camera, CameraPatch, Job, Motion, PickKind, Project, Role } from "../api/types";
import { describeError, plainImportError } from "../lib/errors";
import { MOTIONS, roleOptions } from "../lib/cameraOptions";
import { latestJob } from "../lib/jobs";
import type { WarningEnv } from "../lib/mediaWarnings";
import { formatDuration } from "../lib/timecode";
import ConfirmDialog from "./ConfirmDialog";
import { MenuButton } from "../ui/Menu";
import { InfoTip } from "../ui/InfoTip";
import JobProgress from "./JobProgress";
import PathInput from "./PathInput";
import RecordingRow from "./RecordingRow";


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

const NEW_ROLE = "__new__";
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
  const roleDone = useRef(false);
  const roleSelectRef = useRef<HTMLSelectElement>(null);
  const refocusRole = useRef(false);
  const pasteRef = useRef<HTMLButtonElement>(null);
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
      pasteRef.current?.focus();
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
  const pickBtn = (kind: PickKind, idle: string) => (
    <button type="button" className="btn" disabled={readOnly || picking !== null} onClick={() => void pickAndImport(kind)}>
      {picking === kind ? "Waiting for Finder…" : idle}
    </button>
  );

  return (
    <section ref={cardRef} className="panel cam-card" aria-labelledby={labelId}>
      <div className="panel-head">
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
            <h2 id={labelId} className="cam-label">
              {view.label}
            </h2>
            <button ref={renameRef} type="button" className="btn ghost" aria-label={`Rename ${view.label}`} disabled={readOnly} onClick={startEdit}>
              ✎
            </button>
          </>
        )}
        {editing && (
          <span id={labelId} className="sr-only">
            {view.label}
          </span>
        )}
        {newRole === null ? (
          <label className="inline-field">
            Role
            <select
              ref={roleSelectRef}
              className="input"
              value={view.role}
              disabled={readOnly}
              onChange={(e) => (e.target.value === NEW_ROLE ? (roleDone.current = false, setNewRole("")) : void save({ role: e.target.value as Role }, "role"))}
            >
              {roles.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
              {!roles.some(([v]) => v === view.role) && <option value={view.role}>{view.role}</option>}
              <option value={NEW_ROLE}>New role…</option>
            </select>
          </label>
        ) : (
          <input
            className="input cam-role-input"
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
        <label className="inline-field">
          Motion
          <select className="input" value={view.motion} disabled={readOnly} onChange={(e) => void save({ motion: e.target.value as Motion }, "motion")}>
            {MOTIONS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <InfoTip label="Motion">How steady this camera is. MultiCut uses it to judge shaky footage; it isn't the Motion effect.</InfoTip>
        <span className="grow muted">
          {recs.length ? (
            <>
              {plural(recs.length, "recording", "recordings")} · <span className="mono">{formatDuration(total)}</span>
            </>
          ) : (
            "No footage yet"
          )}
        </span>
        {pickBtn("files", "Add files…")}
        {pickBtn("folder", "Add folder…")}
        <MenuButton
          label={`Actions for ${view.label}`}
          trigger="⋯"
          triggerClass="btn ghost"
          disabled={readOnly}
          items={[{ label: "Remove camera", danger: true, onSelect: () => setRemoving(true) }]}
        />
      </div>
      {saveError && (
        <p className="field-error panel-body" role="alert">
          {saveError}
        </p>
      )}
      <div className="panel-body stack">
        {picking && <p className="hint">The Finder picker may be behind this window.</p>}
        {pickError && (
          <p className="field-error" role="alert">
            {pickError}
          </p>
        )}
        {!importing && recs.length === 0 && !importFailed && <p className="muted">Add files or a folder from this camera.</p>}
        {recs.length > 0 && !pathOpen ? (
          <div>
            <button ref={pasteRef} type="button" className="btn ghost paste-path" disabled={readOnly} onClick={() => setPathOpen(true)}>
              Paste a path…
            </button>
          </div>
        ) : (
          <PathInput
            label={`Path for ${view.label}`}
            placeholder="/Volumes/… paste a path to a file or folder"
            disabled={readOnly}
            autoFocus={pathOpen}
            onCancel={
              recs.length > 0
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
        {importFailed && (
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
        {recs.length > 0 && (
          <ul className="rows recs">
            {recs.map((r) => (
              <RecordingRow key={r.id} rec={r} project={project} jobs={jobs} jobEta={jobEta} env={env} readOnly={readOnly} checkingLut={checkingLut} onChanged={onChanged} upsertJob={upsertJob} onCheckLut={onCheckLut} onRemoved={focusActions} />
            ))}
          </ul>
        )}
      </div>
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
