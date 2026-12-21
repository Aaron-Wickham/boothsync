import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type MouseEvent as ReactMouseEvent, type Ref } from "react";
import { Icon } from "../ui/Icon";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, openProjectFolder, removeProject } from "../api/client";
import type { Project, ProjectHome, ProjectSummary } from "../api/types";
import ConfirmDialog from "../components/ConfirmDialog";
import { desktop } from "../lib/desktop";
import { useEngineEvents, useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { normalizePath, projectFolder, truncateMiddle } from "../lib/path";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { Field } from "../ui/Field";
import { ContextMenu, type MenuItem } from "../ui/Menu";
import { useToast } from "../ui/Toast";

type Load = { state: "loading" } | { state: "error"; error: ApiError } | { state: "ready"; projects: ProjectSummary[] };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Above this many projects the grid gets a name filter. */
const SEARCH_FROM = 9;
const PATH_CHARS = 44;

const STEP_NAME: Record<string, string> = { import: "Import", sync: "Sync", drops: "Drops", cuts: "Cuts", motion: "Motion", export: "Export", clips: "Clips" };

/** "just now", "12 min ago", "3 h ago", "yesterday", "5 days ago", else the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** 1:02:05 or 31:24 */
export function clock(seconds: number): string {
  const t = Math.round(seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const lastTouched = (p: ProjectSummary) => p.home?.modified_at ?? p.created_at;
const openPath = (p: ProjectSummary) => `/p/${p.id}/${p.home?.stage.step ?? "import"}`;
const thumbUrl = (p: ProjectSummary) => (p.home?.thumb_key ? `/api/projects/${p.id}/thumb?k=${p.home.thumb_key}` : null);

/** The set at a glance: songs as alternating blocks along the music, shown drops as ticks. */
function SetStrip({ home }: { home: ProjectHome }) {
  if (!home.strip || !home.strip.songs.length) return <div className="set-strip empty" aria-hidden="true" />;
  return (
    <div className="set-strip" aria-hidden="true">
      {home.strip.songs.map(([a, b], i) => (
        <span key={`s${i}`} className={`song${i % 2 ? " alt" : ""}`} style={{ left: `${a * 100}%`, width: `${Math.max(0, b - a) * 100}%` }} />
      ))}
      {home.strip.drops.map((t, i) => (
        <span key={`d${i}`} className="drop" style={{ left: `${t * 100}%` }} />
      ))}
    </div>
  );
}

function Thumb({ p, big }: { p: ProjectSummary; big?: boolean }) {
  const url = thumbUrl(p);
  const [broken, setBroken] = useState(false);
  // the picture can take a few seconds the first time: a soft shimmer until it arrives
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => setBroken(false), [url]);
  const d = p.home?.duration_s;
  const loading = !!url && !broken && loaded !== url;
  return (
    <div className={`thumb${big ? " big" : ""}${url && !broken ? "" : " none"}${loading ? " pic-loading" : ""}`}>
      {url && !broken && <img src={url} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(url)} onError={() => setBroken(true)} />}
      {d ? <span className="thumb-time mono">{clock(d)}</span> : null}
    </div>
  );
}

function Status({ home }: { home: ProjectHome }) {
  return (
    <span className={`home-status tone-${home.stage.tone}`}>
      <span className="dot" aria-hidden="true" />
      {home.stage.label}
    </span>
  );
}

/** The project's own folder can't be found (moved, renamed, its drive away): Locate… can point at it again. */
const folderMissing = (p: ProjectSummary) => p.offline && !p.sync_summary;

const facts = (p: ProjectSummary) => {
  const h = p.home;
  const out: string[] = [];
  if (h?.songs) out.push(plural(h.songs, "song"));
  if (h?.drops) out.push(plural(h.drops, "drop"));
  if (p.camera_count) out.push(plural(p.camera_count, "camera"));
  return out;
};

export default function ProjectsHome() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; p: ProjectSummary } | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  // the folder dialog: open a project folder, or (with `locate`) point a missing project at its folder
  const [opening, setOpening] = useState<{ locate?: ProjectSummary; path?: string; error?: string } | null>(null);
  const lost = useEngineLost();
  const toast = useToast();
  // the app bar's project menu sends "New project…" here as ?new=1
  const [search, setSearch] = useSearchParams();
  useEffect(() => {
    if (search.get("new") !== "1") return;
    setSearch({}, { replace: true });
    if (!lost) setCreating(true);
  }, [search, setSearch, lost]);
  const newBtn = useRef<HTMLButtonElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const idBase = useId();

  useEffect(() => {
    let live = true;
    desktop()?.version().then((v) => live && setVersion(v), () => {});
    return () => {
      live = false;
    };
  }, []);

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
    () => (load.state === "ready" ? [...load.projects].sort((a, b) => lastTouched(b).localeCompare(lastTouched(a))) : []),
    [load],
  );
  const searchable = projects.length >= SEARCH_FROM;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return searchable && q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
  }, [projects, query, searchable]);
  const current = projects.find((p) => !p.offline && p.home) ?? null;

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
      } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        // roving focus over the open cards in reading order; Enter then follows the focused link natively
        const links = [...(grid.current?.querySelectorAll<HTMLElement>("a.card-link") ?? [])];
        if (!links.length) return;
        e.preventDefault();
        const at = links.indexOf(document.activeElement as HTMLElement);
        const cols = Math.max(1, getComputedStyle(grid.current!).gridTemplateColumns.split(" ").length);
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? cols : -cols;
        const to = at < 0 ? 0 : Math.min(links.length - 1, Math.max(0, at + step));
        links[to].focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [creating, lost, projects]);

  const navigate = useNavigate();
  const app = desktop();
  /** a project folder was opened: a located project is back in the grid; any other one opens */
  const opened = (project: Project, locate?: ProjectSummary) => {
    setOpening(null);
    if (!locate) return navigate(`/p/${project.id}/import`);
    refresh(true);
    toast(project.id === locate.id ? `Found ${project.name}.` : `${project.name} is in your projects now.`);
  };
  /** In the app Finder's picker comes first; a browser (or a folder that didn't open) gets the path field. */
  async function openFolder(locate?: ProjectSummary) {
    if (!app) return setOpening({ locate });
    let path: string | undefined;
    try {
      path = (await api.pick("folder")).paths[0];
      if (path) opened(await openProjectFolder(path), locate);
    } catch (e) {
      setOpening({ locate, path, error: describeError(e, path ? "Couldn't open that folder. Try again." : "The folder picker failed.") });
    }
  }
  const removed = (p: ProjectSummary, folder: string) => {
    setRemoving(null);
    refresh(true);
    toast(`Removed ${p.name}.`, {
      action: {
        label: "Undo",
        onClick: () =>
          void openProjectFolder(folder).then(
            () => refresh(true),
            (e) => toast(describeError(e, "Couldn't put it back. Open its folder instead.")),
          ),
      },
    });
  };
  const menuItems = (p: ProjectSummary): MenuItem[] => [
    ...(!p.offline ? [{ label: "Open", onSelect: () => navigate(openPath(p)) }] : []),
    ...(folderMissing(p) ? [{ label: "Locate…", onSelect: () => void openFolder(p) }] : []),
    ...(app?.reveal ? [{ label: "Show in Finder", disabled: p.offline, onSelect: () => void app.reveal!(p.folder) }] : []),
    {
      label: "Copy folder path",
      onSelect: () =>
        void navigator.clipboard?.writeText(p.folder).then(
          () => toast("Folder path copied."),
          () => toast("Couldn't copy the path."),
        ),
    },
    { label: "Remove from BoothSync…", danger: true, divider: true, onSelect: () => setRemoving(p) },
  ];
  const onContext = (p: ProjectSummary) => (e: ReactMouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, p });
  };

  const reasonId = `${idBase}-lost`;
  const empty = load.state === "ready" && projects.length === 0;
  const settings = app?.openSettings ? (
    <button type="button" className="rail-link" onClick={() => void app.openSettings!()}>
      Settings
    </button>
  ) : (
    <Link className="rail-link" to="/settings">
      Settings
    </Link>
  );

  // no projects yet (a first launch): one screen that says what BoothSync needs, and starts from the set folder
  const folderDialog = opening && (
    <OpenFolderDialog key={opening.locate?.id ?? "open"} {...opening} onClose={() => setOpening(null)} onOpened={(p) => opened(p, opening.locate)} />
  );
  if (empty)
    return (
      <>
        <Welcome lost={lost} onEmpty={() => setCreating(true)} onOpen={() => void openFolder()} emptyRef={newBtn} />
        {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
        {folderDialog}
      </>
    );

  return (
    <main className="screen home">
      <nav className="home-rail" aria-label="Projects home">
        <button
          ref={newBtn}
          // plain: with no projects the empty card holds the one accent New project
          className="btn lg rail-new"
          disabled={lost}
          aria-describedby={lost ? reasonId : undefined}
          aria-keyshortcuts="N"
          onClick={() => setCreating(true)}
        >
          <Icon name="add" />
          New project
          <kbd aria-hidden="true">N</kbd>
        </button>
        <button type="button" className="rail-link" disabled={lost} title="Open a project folder that's already on this Mac or a drive" onClick={() => void openFolder()}>
          Open project…
        </button>
        <div className="rail-links">
          <span className="rail-link current" aria-current="page">
            Projects
          </span>
          {settings}
        </div>
        <div className="rail-foot">
          <span className={`home-status ${lost ? "tone-review" : "tone-ok"}`} id={reasonId}>
            <span className="dot" aria-hidden="true" />
            {lost ? "Can't reach the engine" : "Engine running"}
          </span>
          {version && <span className="muted mono">BoothSync {version}</span>}
        </div>
      </nav>

      <div className="home-main">
        <div className="home-head">
          <h1>Projects</h1>
          {searchable && (
            <input
              className="input home-find"
              type="search"
              aria-label="Find a set"
              placeholder="Find a set"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>

        {load.state === "loading" && (
          <div aria-busy="true">
            <span className="sr-only" role="status">
              Loading projects
            </span>
            <div className="continue sk" aria-hidden="true">
              <span className="skeleton thumb big" />
              <span className="skeleton skeleton-row" />
            </div>
            <div className="card-grid sk" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span key={i} className="skeleton card-sk" />
              ))}
            </div>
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
              icon="project"
              title="Start your first project"
              hint="Make one project per set, on the drive with your footage. You'll add the master audio and each camera next."
              action={
                <button type="button" className="btn primary empty-new" disabled={lost} aria-keyshortcuts="N" onClick={() => setCreating(true)}>
                  <Icon name="add" />
                  New project <kbd aria-hidden="true">N</kbd>
                </button>
              }
            />
          </div>
        )}

        {current && !query && (
          <section className="continue" aria-labelledby={`${idBase}-cont`} onContextMenu={onContext(current)}>
            <Thumb p={current} big />
            <div className="continue-body">
              <span className="eyebrow">Continue</span>
              <h2 id={`${idBase}-cont`} className="continue-name">
                {current.name}
              </h2>
              <p className="muted continue-facts">
                {[...facts(current), `edited ${ago(lastTouched(current))}`].join(" · ")}
              </p>
              <SetStrip home={current.home!} />
              <div className="continue-foot">
                <Status home={current.home!} />
                <Link className="btn primary lg" to={openPath(current)}>
                  Continue to {STEP_NAME[current.home!.stage.step] ?? "the project"}
                </Link>
              </div>
            </div>
          </section>
        )}

        {load.state === "ready" && projects.length > 0 && (
          <section aria-labelledby={`${idBase}-all`}>
            <h2 id={`${idBase}-all`} className="home-sub">
              All projects <span className="muted">{shown.length === projects.length ? projects.length : `${shown.length} of ${projects.length}`}</span>
            </h2>
            {shown.length === 0 && <p className="muted">No set called “{query.trim()}”.</p>}
            <div ref={grid} className="card-grid">
              {shown.map((p) => {
                const descId = `${idBase}-${p.id}`;
                const body = (
                  <>
                    <Thumb p={p} />
                    <div className="card-body">
                      <span className="card-name" title={p.name}>{p.name}</span>
                      {p.home ? <SetStrip home={p.home} /> : <div className="set-strip empty" aria-hidden="true" />}
                      <span className="card-foot">
                        {p.offline ? (
                          <span className="home-status tone-muted">
                            <span className="dot" aria-hidden="true" />
                            Drive offline
                          </span>
                        ) : (
                          p.home && <Status home={p.home} />
                        )}
                        <span className="muted card-when">{ago(lastTouched(p))}</span>
                      </span>
                    </div>
                  </>
                );
                return p.offline ? (
                  <div key={p.id} className="card offline" aria-describedby={descId} onContextMenu={onContext(p)}>
                    {body}
                    <span id={descId} className="card-path mono" title={p.folder}>
                      Connect the drive with {truncateMiddle(p.folder, PATH_CHARS)}
                    </span>
                    {folderMissing(p) && (
                      // not dimmed with the card: Locate… is the one thing to do here
                      <span className="row card-locate">
                        <button type="button" className="btn sm" disabled={lost} title="Moved or renamed the folder? Point BoothSync at it." onClick={() => void openFolder(p)}>
                          Locate…
                        </button>
                      </span>
                    )}
                  </div>
                ) : (
                  <Link
                    key={p.id}
                    className="card card-link"
                    to={openPath(p)}
                    title={p.folder}
                    aria-label={p.name}
                    aria-describedby={descId}
                    onContextMenu={onContext(p)}
                  >
                    {body}
                    <span id={descId} className="sr-only">
                      {[p.home?.stage.label, ...facts(p), `edited ${ago(lastTouched(p))}`, `Folder ${p.folder}`].filter(Boolean).join(", ")}
                    </span>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} label={menu.p.name} items={menuItems(menu.p)} onClose={() => setMenu(null)} />}
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
      {removing && <RemoveProjectDialog project={removing} onClose={() => setRemoving(null)} onRemoved={(folder) => removed(removing, folder)} />}
      {folderDialog}
    </main>
  );
}

/**
 * "Remove from BoothSync…": the project leaves the list and nothing else happens (its folder,
 * footage and exports stay; opening the folder brings it back). Also used by the app bar's project card.
 */
export function RemoveProjectDialog({ project, onClose, onRemoved }: { project: { id: string; name: string }; onClose: () => void; onRemoved: (folder: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      onRemoved((await removeProject(project.id)).folder);
    } catch (e) {
      setError(describeError(e, "Couldn't remove it. Try again.", { plainOnly: true }));
      setBusy(false);
    }
  }
  return (
    <ConfirmDialog title={`Remove ${project.name} from BoothSync?`} confirmLabel="Remove" busyLabel="Removing…" busy={busy} error={error} onConfirm={() => void confirm()} onCancel={onClose}>
      Its folder and footage stay where they are.
    </ConfirmDialog>
  );
}

/**
 * A project folder by its path: "Open a project folder" (one that was removed, or made elsewhere), or
 * "Locate {name}" for a project whose folder moved. In the app Choose… opens Finder's picker.
 */
function OpenFolderDialog({ locate, path: startPath = "", error: startError, onClose, onOpened }: { locate?: ProjectSummary; path?: string; error?: string; onClose: () => void; onOpened: (p: Project) => void }) {
  const formId = useId();
  const app = desktop();
  const [path, setPath] = useState(startPath);
  const [busy, setBusy] = useState<"open" | "pick" | null>(null);
  const [error, setError] = useState<string | null>(startError ?? null);

  async function open(raw: string) {
    const folder = normalizePath(raw);
    if (!folder || busy) return;
    setBusy("open");
    setError(null);
    try {
      onOpened(await openProjectFolder(folder));
    } catch (e) {
      setError(describeError(e, "Couldn't open that folder. Try again."));
      setBusy(null);
    }
  }
  async function choose() {
    setBusy("pick");
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) setPath(paths[0]);
    } catch (e) {
      setError(describeError(e, "The folder picker failed."));
    }
    setBusy(null);
  }

  const verb = locate ? "Locate" : "Open";
  return (
    <Dialog
      title={locate ? `Locate ${locate.name}` : "Open a project folder"}
      onClose={onClose}
      dismissible={!busy}
      actions={
        <>
          <button type="button" className="btn" disabled={busy === "open"} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn primary" disabled={!path.trim() || !!busy}>
            {busy === "open" ? (locate ? "Locating…" : "Opening…") : verb}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void open(path);
        }}
      >
        <Field label="Project folder" error={error}>
          {({ id, describedBy }) => (
            <span className="row">
              <input
                id={id}
                className="input grow mono"
                autoFocus
                placeholder="/Volumes/T7/Sets/#013 Panorama Bar"
                title="The folder with project.json in it"
                aria-describedby={describedBy}
                aria-invalid={error ? true : undefined}
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
              {app && (
                <button type="button" className="btn" disabled={!!busy} onClick={() => void choose()}>
                  {busy === "pick" ? "Choosing…" : "Choose…"}
                </button>
              )}
            </span>
          )}
        </Field>
      </form>
    </Dialog>
  );
}

/** /Users/me/… → ~/… */
const homeShort = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
/** The last part of a folder path: a set folder's name becomes the project's. */
const folderBase = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";

/**
 * New project: the set folder first (its name becomes the project's, and Import sorts it straight
 * away), then the name, then where the project is saved. Only the name is needed to create one.
 */
function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const formId = useId();
  const [name, setName] = useState("");
  const [setDir, setSetDir] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | undefined>();
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [picking, setPicking] = useState<"set" | "save" | null>(null);
  const [over, setOver] = useState(false);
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

  /** a set folder: its name fills the Name unless one was typed */
  const takeSetFolder = (path: string) => {
    setSetDir(path);
    setName((cur) => (cur.trim() ? cur : folderBase(path)));
  };

  async function pick(which: "set" | "save") {
    setError(null);
    setPicking(which);
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) {
        if (which === "set") takeSetFolder(paths[0]);
        else setFolder(paths[0]);
      }
    } catch (e) {
      setError(describeError(e, "The folder picker failed."));
    } finally {
      setPicking(null);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const app = desktop();
    if (!app) {
      setError("A browser can't tell where a dropped folder is. Choose it instead.");
      return;
    }
    setError(null);
    takeSetFolder(app.pathForFile(file));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const project = await api.createProject(name.trim(), folder);
      navigate(`/p/${project.id}/import`, setDir ? { state: { setFolder: setDir } } : undefined);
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
      dismissible={!busy && name === "" && !setDir}
      actions={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={formId} className="btn primary" disabled={noName || busy} title={noName ? "Give the project a name to create it." : undefined}>
            {busy ? "Creating…" : "Create"}
          </button>
        </>
      }
    >
      <form id={formId} className="stack new-project" onSubmit={submit}>
        <div
          className={`new-project-drop${over ? " over" : ""}${setDir ? " chosen" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          {setDir ? (
            <div className="row">
              <span className="grow path-tail" title={setDir}>
                <span dir="ltr">{homeShort(setDir)}</span>
              </span>
              <button type="button" className="btn ghost sm" disabled={!!picking} onClick={() => void pick("set")}>
                Change
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setSetDir(null)}>
                Clear
              </button>
            </div>
          ) : (
            <>
              <p className="row">
                <span>Drop the set folder here, or</span>
                <button type="button" className="btn sm" disabled={!!picking} onClick={() => void pick("set")}>
                  {picking === "set" ? "Choosing…" : "Choose…"}
                </button>
              </p>
              <p className="muted new-project-sub">Names the project after it</p>
            </>
          )}
        </div>
        <Field label="Name">
          {({ id, describedBy }) => (
            <input
              id={id}
              className="input"
              autoFocus
              placeholder="#013 Panorama Bar"
              title="The set's name, for example #013 Panorama Bar"
              aria-describedby={describedBy}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <p className="row new-project-where muted" title={[target ? `Project folder: ${target}` : shown, "Put it on the drive with your footage."].filter(Boolean).join("\n")}>
          <span className="new-project-saved">Saved in</span>
          <span className="grow path-tail">
            <span dir="ltr" className="mono">{shown ? homeShort(shown) : "the default folder"}</span>
          </span>
          <button type="button" className="btn ghost sm" disabled={!!picking} onClick={() => void pick("save")}>
            {picking === "save" ? "Choosing…" : "Change"}
          </button>
          {folder && !picking && (
            <button type="button" className="btn ghost sm" onClick={() => setFolder(undefined)}>
              Default
            </button>
          )}
        </p>
        {picking && <p className="sr-only" role="status">Finder picker is open. It may be behind this window.</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}


/**
 * The first launch: no projects yet. One title, the set folder as the one way in (picked or dropped: the
 * project is made from it, named after it, and Import sorts it), what a set folder holds in three tiles,
 * and an empty project for anyone whose files aren't in one folder.
 */
function Welcome({ lost, onEmpty, onOpen, emptyRef }: { lost: boolean; onEmpty: () => void; onOpen: () => void; emptyRef: Ref<HTMLButtonElement> }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<"pick" | "make" | null>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start(path: string) {
    setBusy("make");
    setError(null);
    try {
      const project = await api.createProject(folderBase(path) || "My set");
      navigate(`/p/${project.id}/import`, { state: { setFolder: path } });
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 409
          ? "There's already a project with that name. Start an empty project and name it."
          : describeError(e, "Couldn't make the project. Try again."),
      );
      setBusy(null);
    }
  }
  async function choose() {
    setError(null);
    setBusy("pick");
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) return void (await start(paths[0]));
    } catch (e) {
      setError(describeError(e, "The folder picker failed."));
    }
    setBusy(null);
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const app = desktop();
    if (!app) return setError("A browser can't tell where a dropped folder is. Choose it instead.");
    void start(app.pathForFile(file));
  }

  return (
    <main className="welcome">
      <div className="welcome-head">
        <h1>Make your first edit</h1>
        <p className="muted">Point BoothSync at the folder from one set.</p>
      </div>
      <div
        className={`welcome-drop${over ? " over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
        <button type="button" className="btn primary lg" disabled={lost || busy !== null} onClick={() => void choose()}>
          {busy === "pick" ? "Waiting for Finder…" : busy === "make" ? "Making the project…" : "Choose set folder…"}
        </button>
        <span className="muted">or drop it here</span>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <ol className="welcome-parts" aria-label="What's in a set folder">
        <li>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2" />
          </svg>
          <span className="welcome-part-name">Master audio</span>
          <span className="muted">The recording from your mixer</span>
        </li>
        <li>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="6" width="13" height="12" rx="2" />
            <path d="M16 10l5-3v10l-5-3z" />
          </svg>
          <span className="welcome-part-name">Cameras</span>
          <span className="muted">One folder per camera</span>
        </li>
        <li>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="8" cy="17" r="3" />
            <circle cx="18" cy="15" r="3" />
            <path d="M11 17V5l10-2v12" />
          </svg>
          <span className="welcome-part-name">
            Tracks <span className="muted">· optional</span>
          </span>
          <span className="muted">The files you played, to name each song</span>
        </li>
      </ol>
      <div className="welcome-foot">
        <button ref={emptyRef} type="button" className="btn ghost sm" disabled={lost} aria-keyshortcuts="N" onClick={onEmpty}>
          Start an empty project instead
        </button>
        <button type="button" className="btn ghost sm" disabled={lost} title="A BoothSync project that's already on this Mac or a drive" onClick={onOpen}>
          Open a project folder…
        </button>
        {lost ? (
          <span className="home-status tone-review" role="status">
            <span className="dot" aria-hidden="true" />
            Can't reach the engine
          </span>
        ) : (
          <span className="muted welcome-note">Everything stays on your Mac. Your footage is never changed.</span>
        )}
      </div>
    </main>
  );
}

