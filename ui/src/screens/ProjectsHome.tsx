import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ProjectSummary } from "../api/types";
import { useEngineEvents, useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { projectFolder, truncateMiddle } from "../lib/path";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { Field } from "../ui/Field";
import { NextStepStrip } from "../ui/NextStepStrip";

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
  // "a listen", as Import and the step bar say it (and now Sync)
  const badges = [
    s.manual_required > 0 && <span key="o" className="badge manual">{needs(s.manual_required)} offset</span>,
    s.review > 0 && <span key="r" className="badge review">{needs(s.review)} a listen</span>,
    s.pending > 0 && <span key="p" className="badge offline">{s.pending} not synced</span>,
  ].filter(Boolean);
  if (badges.length) return <>{badges}</>;
  return s.ok > 0 ? <span className="badge ok">Synced</span> : null;
}

const needsListen = (p: ProjectSummary) => (p.sync_summary ? p.sync_summary.review + p.sync_summary.manual_required : 0);

const PICK_UP = "Pick up where you left off.";

/** The one next move on Projects home: open the newest project, or start one when it can't be opened. */
function nextStep(projects: ProjectSummary[]) {
  const newest = projects[0];
  const online = projects.find((p) => !p.offline);
  if (!newest.offline) {
    const n = needsListen(newest);
    const listen = n > 0 ? ` ${n === 1 ? "1 recording needs" : `${n} recordings need`} a listen.` : "";
    return { title: PICK_UP, body: `${newest.name} is your newest project.${listen}`, open: newest, primaryIsOpen: true };
  }
  if (online) {
    return { title: PICK_UP, body: `${newest.name} is offline. Connect its drive, or open ${online.name}.`, open: online, primaryIsOpen: false };
  }
  return { title: "Your projects are offline.", body: "Connect their drive to open them, or start a new project.", open: null, primaryIsOpen: false };
}

export default function ProjectsHome() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [creating, setCreating] = useState(false);
  const lost = useEngineLost();
  // the app bar's project menu sends "New project…" here as ?new=1
  const [search, setSearch] = useSearchParams();
  useEffect(() => {
    if (search.get("new") !== "1") return;
    setSearch({}, { replace: true });
    if (!lost) setCreating(true);
  }, [search, setSearch, lost]);
  const newBtn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const idBase = useId();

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
    const onKey = (e: KeyboardEvent) => {
      if (creating || lost || topLayerOpen() || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setCreating(true);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        // roving focus over the open rows; Enter then follows the focused link natively
        const links = [...(list.current?.querySelectorAll<HTMLElement>("a.row-link") ?? [])];
        if (!links.length) return;
        e.preventDefault();
        const at = links.indexOf(document.activeElement as HTMLElement);
        const to = at < 0 ? 0 : Math.min(links.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)));
        links[to].focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [creating, lost, projects]);

  const empty = load.state === "ready" && projects.length === 0;
  const step = load.state === "ready" && projects.length > 0 ? nextStep(projects) : null;
  const reasonId = `${idBase}-lost`;
  const newProject = (primary: boolean) => (
    <>
      <button
        ref={newBtn}
        className={`btn${primary ? " primary" : ""}`}
        disabled={lost}
        aria-describedby={lost ? reasonId : undefined}
        onClick={() => setCreating(true)}
      >
        New project
      </button>
      {lost && (
        <span id={reasonId} className="muted">
          Can't reach the engine.
        </span>
      )}
    </>
  );

  return (
    <main className="screen projects-home">
      <div className="screen-head">
        <h1>Projects</h1>
        {(load.state === "loading" || load.state === "error") && newProject(false)}
      </div>

      {step && (
        <NextStepStrip
          title={step.title}
          action={step.primaryIsOpen ? (
            <Link className="btn primary" to={`/p/${step.open!.id}/import`}>
              Open {step.open!.name}
            </Link>
          ) : (
            newProject(true)
          )}
          secondary={step.primaryIsOpen ? newProject(false) : step.open && (
            <Link className="btn" to={`/p/${step.open.id}/import`}>
              Open {step.open.name}
            </Link>
          )}
        >
          {step.body}
        </NextStepStrip>
      )}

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
            {load.error.status === 0 ? describeError(load.error, "") : `Couldn't load projects. ${describeError(load.error, "Try again.", { plainOnly: true })}`}
          </span>
          <button className="btn" onClick={() => refresh()}>
            Try again
          </button>
        </div>
      )}

      {empty && (
        <div className="panel panel-pad">
          <EmptyState
            title="Start your first project"
            action={newProject(true)}
          >
            Make one project per set, on the drive with your footage. You'll add the master audio and each camera next.
          </EmptyState>
        </div>
      )}

      {load.state === "ready" && projects.length > 0 && (
        <div className="panel">
          <ul ref={list} className="rows projects">
            {projects.map((p) => {
              const descId = `${idBase}-${p.id}`;
              return (
                <li key={p.id} className={p.offline ? "offline" : undefined} aria-describedby={p.offline ? descId : undefined}>
                  {p.offline ? (
                    <span className="name grow">{p.name}</span>
                  ) : (
                    <span className="name grow">
                      <Link className="row-link" to={`/p/${p.id}/import`} aria-describedby={descId}>
                        {p.name}
                      </Link>
                    </span>
                  )}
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
                  {p.offline && <span className="meta">Connect drive</span>}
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
  const formId = useId();
  const reasonId = `${formId}-reason`;
  const [name, setName] = useState("");
  const [folder, setFolder] = useState<string | undefined>();
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const noName = !name.trim();
  const shown = folder ?? defaultDir;
  const target = shown ? projectFolder(shown, name) : null;
  return (
    // typed input is not thrown away by a stray Esc or scrim click; an empty form closes as usual
    <Dialog
      title="New project"
      onClose={onClose}
      dismissible={!busy && name === ""}
      actions={
        <>
          {noName && (
            <span id={reasonId} className="muted grow">
              Give the project a name to create it.
            </span>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn primary" disabled={noName || busy} aria-describedby={noName ? reasonId : undefined}>
            {busy ? "Creating…" : "Create project"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit}>
        <Field label="Name" hint="For example: #013 Panorama Bar">
          {({ id, describedBy }) => (
            <input id={id} className="input" autoFocus aria-describedby={describedBy} value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </Field>
        <div className="field">
          <span className="field-label">Folder</span>
          <div className="row">
            <span className={`grow mono path${folder ? "" : " muted"}`} title={shown ?? undefined}>
              {shown ?? "Default location"}
            </span>
            <button type="button" className="btn" disabled={picking} onClick={chooseFolder}>
              {picking ? "Choose folder…" : "Choose folder"}
            </button>
            {folder && !picking && (
              <button type="button" className="btn" onClick={() => setFolder(undefined)}>
                Use default folder
              </button>
            )}
          </div>
          {picking ? (
            <p className="hint">Finder picker is open. It may be behind this window.</p>
          ) : folder ? (
            <p className="hint">MultiCut makes the project folder inside the folder you choose.</p>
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
      </form>
    </Dialog>
  );
}
