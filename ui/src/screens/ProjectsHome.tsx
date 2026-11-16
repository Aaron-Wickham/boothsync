import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ProjectSummary } from "../api/types";
import { useDialogFocus } from "../lib/dialog";
import { useEngineEvents, useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { projectFolder, truncateMiddle } from "../lib/path";
import { isTyping, modalOpen } from "../lib/shortcuts";

type Load = { state: "loading" } | { state: "error"; error: ApiError } | { state: "ready"; projects: ProjectSummary[] };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const PATH_CHARS = 38; // about 280px of 12px mono

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

function SyncBadge({ p }: { p: ProjectSummary }) {
  const s = p.sync_summary;
  if (!s) return null;
  const needs = (n: number) => (n === 1 ? "1 needs" : `${n} need`);
  const badges = [
    s.manual_required > 0 && <span key="o" className="badge manual">{needs(s.manual_required)} offset</span>,
    s.review > 0 && <span key="r" className="badge review">{needs(s.review)} review</span>,
    s.pending > 0 && <span key="p" className="badge offline">{s.pending} not synced</span>,
  ].filter(Boolean);
  if (badges.length) return <>{badges}</>;
  return s.ok > 0 ? <span className="badge ok">Synced</span> : null;
}

export default function ProjectsHome() {
  const navigate = useNavigate();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const selectedRef = useRef<number | null>(null);
  const newBtn = useRef<HTMLButtonElement>(null);
  const idBase = useId();
  const lost = useEngineLost();

  /** `silent` keeps the current list on screen (focus and reconnect refetches). */
  const refresh = useCallback((silent = false) => {
    if (!silent) setLoad({ state: "loading" });
    api.listProjects().then(
      (projects) => setLoad({ state: "ready", projects }),
      (e) => setLoad((cur) => (silent && cur.state === "ready" ? cur : { state: "error", error: asApiError(e) })),
    );
  }, []);

  useEffect(() => refresh(), [refresh]);
  useEffect(() => {
    const onFocus = () => refresh(true);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  useEngineEvents((e) => e.type === "reconnected" && refresh(true));

  const projects = useMemo(
    () => (load.state === "ready" ? [...load.projects].sort((a, b) => b.created_at.localeCompare(a.created_at)) : []),
    [load],
  );

  // After the dialog closes (opened with N, so nothing to restore focus to), land on "New project".
  const wasCreating = useRef(false);
  useEffect(() => {
    if (wasCreating.current && !creating && document.activeElement === document.body) newBtn.current?.focus();
    wasCreating.current = creating;
  }, [creating]);

  useEffect(() => {
    // Keep the index in a ref too: two keys can arrive before React re-renders.
    const move = (f: (s: number | null) => number) => {
      selectedRef.current = f(selectedRef.current);
      setSelected(selectedRef.current);
    };
    const onKey = (e: KeyboardEvent) => {
      if (creating || modalOpen() || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setCreating(true);
      } else if (e.key === "ArrowDown" && projects.length) {
        e.preventDefault();
        move((s) => (s == null ? 0 : Math.min(projects.length - 1, s + 1)));
      } else if (e.key === "ArrowUp" && projects.length) {
        e.preventDefault();
        move((s) => (s == null ? 0 : Math.max(0, s - 1)));
      } else if (e.key === "Enter" && selectedRef.current != null && !(e.target instanceof HTMLElement && ["BUTTON", "A"].includes(e.target.tagName))) {
        const p = projects[selectedRef.current!];
        if (p && !p.offline) navigate(`/p/${p.id}/import`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [creating, projects, navigate]);

  const empty = load.state === "ready" && projects.length === 0;

  return (
    <main className="screen">
      <div className="screen-head">
        <h1>Projects</h1>
        <button ref={newBtn} className={`btn${empty ? "" : " primary"}`} onClick={() => setCreating(true)}>
          New project
        </button>
      </div>

      {load.state === "loading" && (
        <div className="panel" aria-busy="true">
          <span className="sr-only" role="status">
            Loading projects
          </span>
          <ul className="rows sk" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <li key={i}>
                <span className="skeleton skeleton-row" />
              </li>
            ))}
          </ul>
        </div>
      )}

      {load.state === "error" && !(lost && load.error.status === 0) && (
        <div className="notice error" role="alert">
          <span className="grow">
            {load.error.status === 0 ? describeError(load.error, "") : `Couldn't load projects: ${describeError(load.error, "Try again.")}`}
          </span>
          <button className="btn" onClick={() => refresh()}>
            Retry
          </button>
        </div>
      )}

      {empty && (
        <div className="panel panel-pad empty">
          <p>No projects yet. Create one to start syncing footage.</p>
          <button className="btn primary" onClick={() => setCreating(true)}>
            New project
          </button>
        </div>
      )}

      {load.state === "ready" && projects.length > 0 && (
        <div className="panel">
          <ul className="rows projects">
            {projects.map((p, i) => {
              const descId = `${idBase}-${p.id}`;
              const open = () => !p.offline && navigate(`/p/${p.id}/import`);
              return (
                <li
                  key={p.id}
                  className={`${p.offline ? "offline" : ""}${selected === i ? " selected" : ""}`.trim()}
                  aria-current={selected === i ? "true" : undefined}
                  aria-describedby={descId}
                  onClick={open}
                >
                  <span className="name grow">{p.name}</span>
                  {p.offline && (
                    <span className="badge offline">
                      <span aria-hidden="true">⊘ </span>Offline
                    </span>
                  )}
                  <SyncBadge p={p} />
                  <span className="meta">{plural(p.camera_count, "camera")}</span>
                  <span className="meta mono">{formatDate(p.created_at)}</span>
                  <span className="mono path" title={p.folder}>
                    {truncateMiddle(p.folder, PATH_CHARS)}
                  </span>
                  <span id={descId} className="sr-only">
                    {p.offline ? `Offline. Connect the drive with ${p.folder} to open.` : `Folder ${p.folder}`}
                  </span>
                  {p.offline ? (
                    <span className="meta">Connect drive</span>
                  ) : (
                    <Link className="btn" to={`/p/${p.id}/import`} aria-label={`Open ${p.name}`} onClick={(e) => e.stopPropagation()}>
                      Open
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </main>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const ref = useRef<HTMLFormElement>(null);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | undefined>();
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDialogFocus(ref);

  useEffect(() => {
    let live = true;
    api.health().then(
      (h) => live && setDefaultDir(h.default_project_dir),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  async function chooseFolder() {
    setError(null);
    setPicking(true);
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) setFolder(paths[0]);
    } catch (e) {
      setError(describeError(e, "The folder picker failed."));
    } finally {
      setPicking(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const project = await api.createProject(name.trim(), folder);
      navigate(`/p/${project.id}/import`);
    } catch (err) {
      setError(describeError(err, "Couldn't create the project. Try again."));
      setBusy(false);
    }
  }

  const shown = folder ?? defaultDir;
  const target = shown ? projectFolder(shown, name) : null;
  return (
    <div className="overlay">
      <form ref={ref} className="panel dialog" role="dialog" aria-modal="true" aria-labelledby="np-title" onSubmit={submit}>
        <h2 id="np-title">New project</h2>
        <div className="field">
          <label htmlFor="np-name">Name</label>
          <input
            id="np-name"
            className="input"
            autoFocus
            placeholder="#013 Panorama Bar"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <span className="field-label">Folder</span>
          <div className="row">
            <span className={`grow mono path${folder ? "" : " muted"}`} title={shown ?? undefined}>
              {shown ?? "Default location"}
            </span>
            <button type="button" className="btn" disabled={picking} onClick={chooseFolder}>
              {picking ? "Choose folder…" : "Choose folder"}
            </button>
          </div>
          {picking ? (
            <p className="hint">Finder picker is open. It may be behind this window.</p>
          ) : folder ? (
            <p className="hint">SetCut makes the project folder inside the folder you choose.</p>
          ) : (
            <p className="hint">Put it on the drive with your footage.</p>
          )}
          {target && (
            <p className="hint">
              Project folder: <span className="mono path-preview">{target}</span>
            </p>
          )}
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="row dialog-actions">
          <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!name.trim() || busy}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </div>
      </form>
    </div>
  );
}
