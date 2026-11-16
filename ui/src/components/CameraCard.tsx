import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Camera, CameraPatch, Job, Motion, PickKind, Project, Role } from "../api/types";
import { describeError } from "../lib/errors";
import { latestJob } from "../lib/jobs";
import type { WarningEnv } from "../lib/mediaWarnings";
import { formatDuration } from "../lib/timecode";
import ConfirmDialog from "./ConfirmDialog";
import JobProgress from "./JobProgress";
import PathInput from "./PathInput";
import RecordingRow from "./RecordingRow";

export const ROLES: [Role, string][] = [
  ["wide", "Wide"],
  ["decks", "Decks"],
  ["dj_face", "DJ face"],
  ["crowd", "Crowd"],
  ["other", "Other"],
];
const MOTIONS: [Motion, string][] = [
  ["fixed", "Fixed"],
  ["mobile", "Mobile"],
];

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

const firstLine = (s: string) => s.split("\n")[0].trim().replace(/\.$/, "");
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
  const labelRef = useRef<HTMLHeadingElement>(null);

  const [picking, setPicking] = useState<PickKind | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const lastPaths = useRef<string[]>([]);

  const [menuOpen, setMenuOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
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
      labelRef.current?.focus();
    }
  }, [editing]);

  useEffect(() => {
    if (!autoEdit) return;
    finished.current = false;
    setDraft(camera.label);
    setEditing(true);
    onEditStarted();
  }, [autoEdit, camera.label, onEditStarted]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        menuBtn.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [menuOpen]);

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

  const recs = camera.recordings;
  const total = recs.reduce((s, r) => s + r.duration_s, 0);
  const importJob = latestJob(jobs, "import", camera.id);
  const importing = importJob?.status === "queued" || importJob?.status === "running";
  const importFailed = importJob?.status === "failed" ? importJob : null;
  const pickBtn = (kind: PickKind, idle: string) => (
    <button type="button" className="btn" disabled={readOnly || picking !== null} onClick={() => void pickAndImport(kind)}>
      {picking === kind ? "Waiting for Finder…" : idle}
    </button>
  );

  return (
    <section className="panel" aria-labelledby={labelId}>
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
            <h2
              ref={labelRef}
              id={labelId}
              aria-description="Press Enter to rename"
              className="cam-label"
              tabIndex={readOnly ? undefined : 0}
              onClick={startEdit}
              onKeyDown={(e) => e.key === "Enter" && startEdit()}
            >
              {view.label}
            </h2>
            <button type="button" className="btn ghost" aria-label={`Rename ${view.label}`} disabled={readOnly} onClick={startEdit}>
              ✎
            </button>
          </>
        )}
        {editing && (
          <span id={labelId} className="sr-only">
            {view.label}
          </span>
        )}
        <label className="inline-field">
          Role
          <select className="input" value={view.role} disabled={readOnly} onChange={(e) => void save({ role: e.target.value as Role }, "role")}>
            {ROLES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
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
        <div className="menu-wrap" ref={menuRef}>
          <button
            ref={menuBtn}
            type="button"
            className="btn ghost"
            aria-label={`Actions for ${view.label}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={readOnly}
            onClick={() => setMenuOpen((o) => !o)}
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="btn ghost danger-text"
                autoFocus
                onClick={() => {
                  menuBtn.current?.focus();
                  setMenuOpen(false);
                  setRemoving(true);
                }}
              >
                Remove camera
              </button>
            </div>
          )}
        </div>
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
        <PathInput label="Path to a file or folder" placeholder="/Volumes/… paste a path to a file or folder" disabled={readOnly} onSubmit={(p) => startImport([p])} />
        {importing && importJob && (
          <JobProgress job={{ ...importJob, message: importJob.message || "Reading files…" }} label={`Import for ${view.label}`} />
        )}
        {importFailed && (
          <div className="notice error" role="alert">
            <span className="grow">
              Couldn't read the footage: {firstLine(importFailed.error ?? "unknown error")}.
              {lastPaths.current.length === 0 && " Add the files again."}
            </span>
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
              <RecordingRow key={r.id} rec={r} project={project} jobs={jobs} jobEta={jobEta} env={env} readOnly={readOnly} checkingLut={checkingLut} onChanged={onChanged} upsertJob={upsertJob} onCheckLut={onCheckLut} />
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
          {`Removes ${view.label}${recs.length ? ` and its ${plural(recs.length, "recording", "recordings")}` : ""} from this project. Your footage files and proxies on disk are not touched.`}
        </ConfirmDialog>
      )}
    </section>
  );
}
