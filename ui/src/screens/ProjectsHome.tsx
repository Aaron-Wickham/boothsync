import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref } from "react";
import { Icon, type IconName } from "../ui/Icon";
import { SlowNote } from "../ui/SlowNote";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, openProjectFolder, removeProject } from "../api/client";
import type { Project, ProjectHome, ProjectSummary } from "../api/types";
import ConfirmDialog from "../components/ConfirmDialog";
import { useMenuState } from "../lib/appMenu";
import { openPath } from "../lib/openPath";
import { droppedFolder } from "../lib/droppedFolder";
import { desktop } from "../lib/desktop";
import { useEngineEvents, useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { NAME_LIMIT, normalizePath, projectFolder, truncateMiddle } from "../lib/path";
import { isTyping } from "../lib/shortcuts";
import { STEP_LABEL, STEP_PATHS } from "../lib/steps";
import { topLayerOpen } from "../ui/layers";
import HomeRail from "../shell/HomeRail";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { ContextMenu, MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { StatusDot, type DotKind } from "../ui/StatusDot";
import { useToast } from "../ui/Toast";

type Load = { state: "loading" } | { state: "error"; error: ApiError } | { state: "ready"; projects: ProjectSummary[] };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** Above this many projects the grid gets a name filter. */
const SEARCH_FROM = 9;
const PATH_CHARS = 44;

/** "just now", "12 min ago", "3 h ago", "yesterday", "5 days ago", else the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(iso).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
}

/** A set's length in words: "42 min", "1 h 5 min". */
export function lengthWords(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(min / 60);
  return h ? [`${h} h`, min % 60 ? `${min % 60} min` : ""].filter(Boolean).join(" ") : `${min} min`;
}

const lastTouched = (p: ProjectSummary) => p.home?.modified_at ?? p.created_at;
const thumbUrl = (p: ProjectSummary) => (p.home?.thumb_key ? `/api/projects/${p.id}/thumb?k=${p.home.thumb_key}` : null);

/** The set at a glance: songs as alternating blocks along the music, shown drops as ticks. */
function SetStrip({ home }: { home: ProjectHome }) {
  if (!home.strip?.songs.length) return null;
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

/** How far the project has got: the eight steps, a check on each done one, as the app bar marks them. */
function StepsDone({ home }: { home: ProjectHome }) {
  const at = STEP_PATHS.indexOf(home.stage.step);
  if (at < 0) return null;
  const doneTo = home.stage.key === "exported" ? at + 1 : at;
  const done = (step: string, i: number) => (home.steps ? home.steps.includes(step) : i < doneTo);
  return (
    <ol className="steps-done" aria-label="Steps">
      {STEP_PATHS.map((step, i) => (
        <li key={step} className={[done(step, i) && "done", i === at && "at"].filter(Boolean).join(" ") || undefined} aria-current={i === at ? "step" : undefined}>
          <Icon name={done(step, i) ? "check" : (step as IconName)} />
          {STEP_LABEL[step]}
          {done(step, i) && <span className="sr-only">, done</span>}
        </li>
      ))}
    </ol>
  );
}

function Thumb({ p, children }: { p: ProjectSummary; children?: ReactNode }) {
  const url = thumbUrl(p);
  const [broken, setBroken] = useState(false);
  // the picture can take a few seconds the first time: a soft shimmer until it arrives
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => setBroken(false), [url]);
  const none = !url || broken;
  return (
    <span className={`ui-tile-picture${none ? " none" : loaded !== url ? " pic-loading" : ""}`}>
      {none ? <Icon name="film" size={20} /> : <img src={url} alt="" loading="lazy" decoding="async" onLoad={() => setLoaded(url)} onError={() => setBroken(true)} />}
      {children}
    </span>
  );
}

const TONE_DOT: Record<string, DotKind> = { ok: "ok", review: "review", running: "running" };

/** The one line under a project's name: how long the set is, and when it was last edited. */
const caption = (p: ProjectSummary) => [p.home?.duration_s ? lengthWords(p.home.duration_s) : null, `edited ${ago(lastTouched(p))}`].filter(Boolean).join(" · ");

/** The project's own folder can't be found (moved, renamed, its drive away): Locate… can point at it again. */
const folderMissing = (p: ProjectSummary) => p.offline && !p.sync_summary;

/** The drive that holds what is missing: the footage's, not the project's own folder when that is here. */
const connectText = (p: ProjectSummary) => `Connect the drive with ${truncateMiddle(p.offline_folder ?? p.folder, PATH_CHARS)}`;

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
  const main = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const idBase = useId();

  /** `silent` keeps the current list on screen (focus and reconnect refetches). */
  const asked = useRef(0);
  const shownList = useRef(0);
  const refresh = useCallback((silent = false) => {
    const mine = ++asked.current;
    if (!silent) setLoad({ state: "loading" });
    api.listProjects().then(
      (projects) => {
        if (mine < shownList.current) return; // a newer list is up already
        shownList.current = mine;
        setLoad({ state: "ready", projects });
      },
      (e) => mine === asked.current && setLoad((cur) => (silent && cur.state === "ready" ? cur : { state: "error", error: asApiError(e) })),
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
  // the menu bar's Open Recent is read again when a project joins, leaves or is renamed (desktop/src/main.js)
  useMenuState("home", { projects: load.state === "ready" ? JSON.stringify(projects.map((p) => [p.id, p.name, folderMissing(p)])) : undefined });
  const searchable = projects.length >= SEARCH_FROM;
  const q = searchable ? query.trim().toLowerCase() : "";
  // the newest project stands on its own above the others, so it is never here twice; a search looks at them all
  const last = projects.find((p) => !folderMissing(p) && p.home) ?? null;
  const newest = q ? null : last;
  const shown = useMemo(
    () => (q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects.filter((p) => p !== newest)),
    [projects, q, newest],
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
      } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        // roving focus over the open projects in reading order; Enter then follows the focused link natively
        const links = [...(main.current?.querySelectorAll<HTMLElement>("a.project-link") ?? [])];
        if (!links.length) return;
        e.preventDefault();
        const at = links.indexOf(document.activeElement as HTMLElement);
        const cols = grid.current ? Math.max(1, getComputedStyle(grid.current).gridTemplateColumns.split(" ").length) : 1;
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
    if (!locate) return navigate(`/p/${project.id}`); // which goes on to its next step (App)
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
    ...(!folderMissing(p) ? [{ label: "Open", onSelect: () => navigate(openPath(p)) }] : []),
    ...(folderMissing(p) ? [{ label: "Locate…", onSelect: () => void openFolder(p) }] : []),
    ...(app?.reveal ? [{ label: "Show in Finder", disabled: folderMissing(p), onSelect: () => void app.reveal!(p.folder) }] : []),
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
      <HomeRail current="projects" lost={lost} lostId={reasonId} newRef={newBtn} newIsNext={load.state === "ready" && !last} onNew={() => setCreating(true)} onOpen={() => void openFolder()} />

      <div ref={main} className="home-main">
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
            <div className="card-grid sk" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span key={i} className="skeleton card-sk" />
              ))}
            </div>
            <SlowNote />
          </div>
        )}

        {load.state === "error" && !(lost && load.error.status === 0) && (
          <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => refresh() }}>
            {load.error.status === 0 ? describeError(load.error, "") : `Couldn't load projects. ${describeError(load.error, "Try again.", { plainOnly: true })}`}
          </Notice>
        )}

        {newest?.home && (
          // the whole card opens the project: the button's own link is stretched over it (app.css), so it is one link, one Tab stop
          <section className="continue" aria-labelledby={`${idBase}-cont`} onContextMenu={onContext(newest)}>
            <Thumb p={newest} />
            <div className="continue-body">
              <h2 id={`${idBase}-cont`} className="continue-name">
                {newest.name}
              </h2>
              <p className="t-label">{caption(newest)}</p>
              {facts(newest).length > 0 && (
                <ul className="continue-facts">
                  {facts(newest).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
              <div className="continue-foot">
                <span className="home-status">
                  {TONE_DOT[newest.home.stage.tone] && <StatusDot kind={TONE_DOT[newest.home.stage.tone]} />}
                  {newest.home.stage.label}
                </span>
                {newest.offline && (
                  <span className="t-caption card-path" title={newest.offline_folder ?? undefined}>
                    {connectText(newest)}
                  </span>
                )}
                <Link className="btn primary lg project-link" to={openPath(newest)}>
                  Continue to {STEP_LABEL[newest.home.stage.step] ?? "the project"}
                </Link>
              </div>
            </div>
            <SetStrip home={newest.home} />
            <StepsDone home={newest.home} />
          </section>
        )}

        {load.state === "ready" && (shown.length > 0 || q) && (
          <section aria-labelledby={`${idBase}-all`}>
            <h2 id={`${idBase}-all`} className="t-heading home-sub">
              {newest ? "Other projects" : q ? `${shown.length} of ${projects.length} projects` : "All projects"}
            </h2>
            {shown.length === 0 && <p className="muted">No set called “{query.trim()}”.</p>}
            <div ref={grid} className="card-grid">
              {shown.map((p) => {
                const descId = `${idBase}-${p.id}`;
                const text = (
                  <span className="ui-tile-text">
                    <span className="ui-tile-name card-name">{p.name}</span>
                    <span className="ui-tile-caption t-caption">{caption(p)}</span>
                  </span>
                );
                return folderMissing(p) ? (
                  <div key={p.id} className="ui-tile card offline" aria-describedby={descId} onContextMenu={onContext(p)}>
                    <Thumb p={p}>
                      <span className="ui-tile-badge">
                        <Badge tone="offline">Drive offline</Badge>
                      </span>
                    </Thumb>
                    <span className="ui-tile-tools">
                      <MenuButton label={`Actions for ${p.name}`} trigger="more" items={menuItems(p)} />
                    </span>
                    {text}
                    <span id={descId} className="t-caption card-path" title={p.folder}>
                      {connectText(p)}
                    </span>
                    <Button size="sm" className="card-locate" disabled={lost} title="Moved or renamed the folder? Point BoothSync at it." onClick={() => void openFolder(p)}>
                      Locate…
                    </Button>
                  </div>
                ) : (
                  <Link key={p.id} className="ui-tile card project-link" to={openPath(p)} title={p.folder} aria-label={p.name} aria-describedby={descId} onContextMenu={onContext(p)}>
                    <Thumb p={p}>
                      {(p.offline || p.home?.stage.tone === "review") && (
                        <span className="ui-tile-badge">{p.offline ? <Badge tone="offline">Drive offline</Badge> : <Badge tone="review">{p.home!.stage.label}</Badge>}</span>
                      )}
                    </Thumb>
                    {text}
                    {p.offline && (
                      <span className="t-caption card-path" title={p.offline_folder ?? undefined}>
                        {connectText(p)}
                      </span>
                    )}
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
      Its folder and footage stay where they are. Any video it is saving stops.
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
          <Button disabled={busy === "open"} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={!path.trim() || !!busy} busy={busy === "open"} busyLabel={locate ? "Locating…" : "Opening…"}>
            {verb}
          </Button>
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
                className="input grow"
                autoFocus
                placeholder="/Volumes/T7/Sets/Friday at Panorama Bar"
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
const folderBase = (p: string) => p.replace(/\/+$/, "").split("/").pop()?.slice(0, NAME_LIMIT) ?? "";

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
    const got = droppedFolder(e.dataTransfer);
    if (!got || busy) return;
    const app = desktop();
    if (!app) {
      setError("A browser can't tell where a dropped folder is. Choose it instead.");
      return;
    }
    if ("error" in got) return setError(got.error);
    setError(null);
    takeSetFolder(app.pathForFile(got.file));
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
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={noName} busy={busy} busyLabel="Creating…" title={noName ? "Give the project a name to create it." : undefined}>
            Create
          </Button>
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
              placeholder="Friday at Panorama Bar"
              title="The set's name, for example Friday at Panorama Bar"
              aria-describedby={describedBy}
              maxLength={NAME_LIMIT}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <p className="row new-project-where muted" title={[target ? `Project folder: ${target}` : shown, "Put it on the drive with your footage."].filter(Boolean).join("\n")}>
          <span className="new-project-saved">Saved in</span>
          <span className="grow path-tail">
            <span dir="ltr">{shown ? homeShort(shown) : "the default folder"}</span>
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
    const got = droppedFolder(e.dataTransfer);
    if (!got || lost || busy) return;
    const app = desktop();
    if (!app) return setError("A browser can't tell where a dropped folder is. Choose it instead.");
    if ("error" in got) return setError(got.error);
    void start(app.pathForFile(got.file));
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
          setOver(!lost && busy === null);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <Icon name="folderOpen" size={20} />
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
          <Icon name="music" size={20} />
          <span className="welcome-part-name">Music</span>
          <span className="muted">The recording from your mixer</span>
        </li>
        <li>
          <Icon name="camera" size={20} />
          <span className="welcome-part-name">Cameras</span>
          <span className="muted">One folder per camera</span>
        </li>
        <li>
          <Icon name="film" size={20} />
          <span className="welcome-part-name">
            Tracks <span className="muted">(optional)</span>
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
          <span className="home-status" role="status">
            <StatusDot kind="review" />
            BoothSync isn't responding
          </span>
        ) : (
          <span className="t-caption">Everything stays on your Mac. Your footage is never changed.</span>
        )}
      </div>
    </main>
  );
}

