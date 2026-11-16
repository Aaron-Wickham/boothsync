import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ProjectSummary } from "../api/types";

type Load = { state: "loading" } | { state: "error"; error: ApiError } | { state: "ready"; projects: ProjectSummary[] };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export default function ProjectsHome() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(() => {
    setLoad({ state: "loading" });
    api.listProjects().then(
      (projects) => setLoad({ state: "ready", projects }),
      (e) => setLoad({ state: "error", error: asApiError(e) }),
    );
  }, []);

  useEffect(refresh, [refresh]);

  return (
    <main className="screen">
      <div className="screen-head">
        <h1>Projects</h1>
        <button className="btn primary" onClick={() => setCreating(true)}>
          New project
        </button>
      </div>

      {load.state === "loading" && (
        <p className="muted" role="status">
          Loading projects...
        </p>
      )}

      {load.state === "error" && (
        <div className="notice error" role="alert">
          <span className="grow">
            {load.error.status === 0
              ? "Can't reach the engine. Start it with scripts/dev.sh, then retry."
              : `Couldn't load projects: ${load.error.detail || load.error.code}`}
          </span>
          <button className="btn" onClick={refresh}>
            Retry
          </button>
        </div>
      )}

      {load.state === "ready" && load.projects.length === 0 && (
        <div className="panel panel-pad">
          <h2>No projects yet</h2>
          <p className="muted">Create one to start syncing footage to your master audio.</p>
        </div>
      )}

      {load.state === "ready" && load.projects.length > 0 && (
        <div className="panel">
          <ul className="rows">
            {load.projects.map((p) => (
              <li key={p.id}>
                <span className="name grow">{p.name}</span>
                {p.offline && <span className="badge offline">Offline</span>}
                <span className="meta">{plural(p.camera_count, "camera")}</span>
                <span className="meta mono">{new Date(p.created_at).toLocaleDateString()}</span>
                {p.offline ? (
                  <button className="btn" disabled aria-label={`Open ${p.name}`} title="The project folder is not available">
                    Open
                  </button>
                ) : (
                  <Link className="btn" to={`/p/${p.id}/import`} aria-label={`Open ${p.name}`}>
                    Open
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </main>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function chooseFolder() {
    setError(null);
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) setFolder(paths[0]);
    } catch (e) {
      setError(asApiError(e).detail || "The folder picker failed.");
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
      const ae = asApiError(err);
      setError(ae.detail || ae.code);
      setBusy(false);
    }
  }

  return (
    <div className="overlay">
      <form className="panel dialog" role="dialog" aria-modal="true" aria-labelledby="np-title" onSubmit={submit}>
        <h2 id="np-title">New project</h2>
        <div className="field">
          <label htmlFor="np-name">Name</label>
          <input id="np-name" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <span className="field-label">Folder</span>
          <div className="row">
            <span className={`grow mono path${folder ? "" : " muted"}`}>{folder ?? "Default location"}</span>
            <button type="button" className="btn" onClick={chooseFolder}>
              Choose folder
            </button>
          </div>
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="row dialog-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!name.trim() || busy}>
            Create project
          </button>
        </div>
      </form>
    </div>
  );
}
