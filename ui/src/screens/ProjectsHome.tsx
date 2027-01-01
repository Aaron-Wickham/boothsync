import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Icon, type IconName } from "../ui/Icon";
import { SlowNote } from "../ui/SlowNote";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, openProjectFolder, removeProject } from "../api/client";
import type { Project, ProjectHome, ProjectSummary } from "../api/types";
import ConfirmDialog from "../components/ConfirmDialog";
import type { Filmed } from "../components/FilmedTiles";
import { useMenuState } from "../lib/appMenu";
import { openPath } from "../lib/openPath";
import { desktop } from "../lib/desktop";
import { useEngineEvents, useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { entryKey, finds, homeEntries } from "../lib/homeList";
import { normalizePath } from "../lib/path";
import { ago, caption, connectText, facts, folderMissing, lastTouched, plural, TONE_DOT } from "../lib/projectFacts";
import { isTyping } from "../lib/shortcuts";
import { EVENT_STEP_PATHS, STEP_LABEL, STEP_PATHS } from "../lib/steps";
import { topLayerOpen } from "../ui/layers";
import HomeRail from "../shell/HomeRail";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { ContextMenu, MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { StatusDot } from "../ui/StatusDot";
import { useToast } from "../ui/Toast";
import EventCard from "./home/EventCard";
import NewProjectDialog from "./home/NewProjectDialog";
import Thumb from "./home/Thumb";
import Welcome from "./home/Welcome";

type Load = { state: "loading" } | { state: "error"; error: ApiError } | { state: "ready"; projects: ProjectSummary[] };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));

/** Above this many projects the grid gets a name filter. */
const SEARCH_FROM = 9;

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

/** How far the project has got: the eight steps (an event's three), a check on each done one, as the app bar marks them. */
function StepsDone({ home, event }: { home: ProjectHome; event: boolean }) {
  const steps = event ? EVENT_STEP_PATHS : STEP_PATHS;
  const at = steps.indexOf(home.stage.step);
  if (at < 0) return null;
  const doneTo = home.stage.key === "exported" ? at + 1 : at;
  const done = (step: string, i: number) => (home.steps ? home.steps.includes(step) : i < doneTo);
  return (
    <ol className="steps-done" aria-label="Steps">
      {steps.map((step, i) => (
        <li key={step} className={[done(step, i) && "done", i === at && "at"].filter(Boolean).join(" ") || undefined} aria-current={i === at ? "step" : undefined}>
          <Icon name={done(step, i) ? "check" : (step as IconName)} />
          {STEP_LABEL[step]}
          {done(step, i) && <span className="sr-only">, done</span>}
        </li>
      ))}
    </ol>
  );
}

export default function ProjectsHome() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  // the new project dialog, by which way in it starts on
  const [creating, setCreating] = useState<Filmed | null>(null);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; p: ProjectSummary } | null>(null);
  const [removing, setRemoving] = useState<ProjectSummary | null>(null);
  // the folder dialog: open a project folder, or (with `locate`) point a missing project at its folder
  const [opening, setOpening] = useState<{ locate?: ProjectSummary; path?: string; error?: string } | null>(null);
  const lost = useEngineLost();
  const toast = useToast();
  // the app bar's project menu sends "New project…" here as ?new=1, and Settings' rail "New event" as ?new=event
  const [search, setSearch] = useSearchParams();
  useEffect(() => {
    const asked = search.get("new");
    if (!asked) return;
    setSearch({}, { replace: true });
    if (!lost) setCreating(asked === "event" ? "event" : "set");
  }, [search, setSearch, lost]);
  const newBtn = useRef<HTMLButtonElement>(null);
  const eventBtn = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLDivElement>(null);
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
  const entries = useMemo(() => homeEntries(projects), [projects]);
  // the newest project or event stands on its own above the others, so it is never here twice; a search looks at them all
  const last = entries.find((e) => e.event || (!folderMissing(e.p) && e.p.home)) ?? null;
  const lead = q ? null : last;
  const found = useMemo(() => (q ? entries.filter((e) => finds(e, q)) : entries.filter((e) => e !== lead)), [entries, q, lead]);
  const newest = lead && !lead.event ? lead.p : null;
  const nights = found.flatMap((e) => (e.event ? [e] : []));
  const shown = found.flatMap((e) => (e.event ? [] : [e.p]));

  // After the dialog closes (opened with N or E, so nothing to restore focus to), land on its own button in the rail.
  const wasCreating = useRef<Filmed | null>(null);
  useEffect(() => {
    if (wasCreating.current && !creating && document.activeElement === document.body) (wasCreating.current === "event" ? (eventBtn.current ?? newBtn.current) : newBtn.current)?.focus();
    wasCreating.current = creating;
  }, [creating]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (creating || lost || topLayerOpen() || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "n" || key === "e") {
        e.preventDefault();
        setCreating(key === "e" ? "event" : "set");
      } else if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        // roving focus over the open projects in reading order; Enter then follows the focused link natively
        const links = [...(main.current?.querySelectorAll<HTMLElement>("a.project-link") ?? [])];
        if (!links.length) return;
        e.preventDefault();
        const at = links.indexOf(document.activeElement as HTMLElement);
        // up and down go by a row of the tiles it is in: an event's sets, or the other projects
        const tiles = at < 0 ? null : links[at].closest(".card-grid");
        const cols = tiles ? Math.max(1, getComputedStyle(tiles).gridTemplateColumns.split(" ").length) : 1;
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

  const eventCard = (e: Extract<(typeof entries)[number], { event: ProjectSummary }>, first: boolean) => (
    <EventCard key={entryKey(e)} event={e.event} sets={e.sets} first={first} lost={lost} menuItems={menuItems} onContext={onContext} onLocate={(p) => void openFolder(p)} />
  );

  const reasonId = `${idBase}-lost`;
  const empty = load.state === "ready" && projects.length === 0;
  // no projects yet (a first launch): one screen that says what BoothSync needs, and starts from the set folder
  const folderDialog = opening && (
    <OpenFolderDialog key={opening.locate?.id ?? "open"} {...opening} onClose={() => setOpening(null)} onOpened={(p) => opened(p, opening.locate)} />
  );
  if (empty)
    return (
      <>
        <Welcome lost={lost} onEmpty={() => setCreating("set")} onOpen={() => void openFolder()} emptyRef={newBtn} />
        {creating && <NewProjectDialog start={creating} onClose={() => setCreating(null)} />}
        {folderDialog}
      </>
    );

  return (
    <main className="screen home">
      <HomeRail current="projects" lost={lost} lostId={reasonId} newRef={newBtn} eventRef={eventBtn} newIsNext={load.state === "ready" && !last} onNew={setCreating} onOpen={() => void openFolder()} />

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

        {lead?.event && eventCard(lead, true)}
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
            <StepsDone home={newest.home} event={!!newest.event} />
          </section>
        )}

        {nights.length > 0 && (
          <section aria-labelledby={`${idBase}-nights`} className="home-nights">
            <h2 id={`${idBase}-nights`} className="t-heading home-sub">
              {q ? `${nights.length} of ${plural(entries.filter((e) => e.event).length, "event")}` : "Other events"}
            </h2>
            {nights.map((e) => eventCard(e, false))}
          </section>
        )}

        {load.state === "ready" && (shown.length > 0 || (q && nights.length === 0)) && (
          <section aria-labelledby={`${idBase}-all`}>
            <h2 id={`${idBase}-all`} className="t-heading home-sub">
              {lead ? "Other projects" : q ? `${shown.length} of ${plural(entries.filter((e) => !e.event).length, "project")}` : "All projects"}
            </h2>
            {shown.length === 0 && <p className="muted">No set called “{query.trim()}”.</p>}
            <div className="card-grid">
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
      {creating && <NewProjectDialog start={creating} onClose={() => setCreating(null)} />}
      {removing && <RemoveProjectDialog project={removing} sets={removing.event?.sets.filter((s) => s.project_id).length} onClose={() => setRemoving(null)} onRemoved={(folder) => removed(removing, folder)} />}
      {folderDialog}
    </main>
  );
}

/**
 * "Remove from BoothSync…": the project leaves the list and nothing else happens (its folder,
 * footage and exports stay; opening the folder brings it back). Also used by the app bar's project card.
 */
export function RemoveProjectDialog({ project, sets = 0, onClose, onRemoved }: { project: { id: string; name: string }; /** an event: the projects made of it */ sets?: number; onClose: () => void; onRemoved: (folder: string) => void }) {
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
      {sets > 0 && <>{sets === 1 ? "Its set stays in your projects." : `Its ${sets} sets stay in your projects.`} </>}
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
