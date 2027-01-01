import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "../ui/Icon";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Project, ProjectSummary } from "../api/types";
import { desktop } from "../lib/desktop";
import { useFitProjectName } from "../lib/fitProjectName";
import { useCarry } from "../lib/useCarry";
import { useSplit } from "../lib/useSplit";
import { openPath } from "../lib/openPath";
import { describeError } from "../lib/errors";
import { NAME_LIMIT } from "../lib/path";
import { lengthWords } from "../lib/lengthWords";
import { ago } from "../lib/projectFacts";
import { RemoveProjectDialog } from "../screens/ProjectsHome";
import { useLayer } from "../ui/layers";
import { Popover } from "../ui/Popover";

/** How many other projects the card lists. */
const RECENT = 3;

type List = { state: "idle" | "loading" | "error" } | { state: "ready"; projects: ProjectSummary[] };

/** its own folder can't be read; footage on an unplugged drive still opens */
const gone = (p: ProjectSummary) => p.offline && !p.sync_summary;

const thumb = (p: ProjectSummary) => (p.home?.thumb_key ? `/api/projects/${p.id}/thumb?k=${p.home.thumb_key}` : null);
const touched = (p: ProjectSummary) => p.home?.modified_at ?? p.created_at;

/** The set's name is in the button while the button fits the card; it is in its tooltip either way. */
const undoLabel = (from: string) => (from.length <= 20 ? `Undo settings from ${from}` : "Undo copied settings");

function Pic({ p, small }: { p: ProjectSummary | undefined; small?: boolean }) {
  const url = p ? thumb(p) : null;
  const [state, setState] = useState<"loading" | "ok" | "broken">("loading");
  useEffect(() => setState("loading"), [url]);
  return (
    <span className={`pm-pic${small ? " sm" : ""}${url && state === "loading" ? " pic-loading" : ""}`} aria-hidden="true">
      {url && state !== "broken" && <img src={url} alt="" decoding="async" onLoad={() => setState("ok")} onError={() => setState("broken")} />}
    </span>
  );
}

/**
 * The open project's name in the app bar opens a small card: this project (picture, one fact line,
 * Rename, Show in Finder and Remove from BoothSync…, which asks first), up to three recent others (one click to open), All projects and
 * New project. Not a pick-one list. The project list loads each time the card opens.
 */
export default function ProjectMenu({ project, onChanged }: { project: Project; /** the project is another kind now: read it again */ onChanged: () => Promise<unknown> }) {
  const navigate = useNavigate();
  const anchor = useRef<HTMLButtonElement>(null);
  const cardId = useId();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<List>({ state: "idle" });
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(project.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [shownName, setShownName] = useState(project.name);
  useEffect(() => setShownName(project.name), [project.name]);
  useFitProjectName(anchor, shownName);
  const app = desktop();
  // while renaming, Esc cancels the rename only (the top layer), not the whole card
  useLayer(open && renaming, () => {
    setDraft(shownName);
    setRenaming(false);
  });

  const asked = useRef(0);
  const load = () => {
    const mine = ++asked.current;
    setList((cur) => (cur.state === "ready" ? cur : { state: "loading" }));
    api.listProjects().then(
      (projects) => mine === asked.current && setList({ state: "ready", projects }),
      () => mine === asked.current && setList((cur) => (cur.state === "ready" ? cur : { state: "error" })),
    );
  };
  const close = () => {
    setOpen(false);
    setRenaming(false);
    setError(null);
  };
  const splitting = useSplit(project.id, () => onChanged().then(close), close); // the confirm takes over from the card
  const carry = useCarry(project);
  const toggle = () => {
    if (open) return close();
    setOpen(true);
    load();
    void carry.load();
  };
  const go = (to: string) => {
    close();
    navigate(to);
  };

  const all = list.state === "ready" ? list.projects : [];
  const me = all.find((p) => p.id === project.id);
  const others = all
    .filter((p) => p.id !== project.id)
    .sort((a, b) => touched(b).localeCompare(touched(a)))
    .slice(0, RECENT);
  const fact = me?.home
    ? [me.home.songs ? `${me.home.songs} ${me.home.songs === 1 ? "song" : "songs"}` : null, me.home.duration_s ? lengthWords(me.home.duration_s) : null].filter(Boolean).join(" · ")
    : null;

  const sending = useRef(false); // Return saves, and leaving the field saves: one request for the two
  async function save() {
    if (sending.current) return;
    const name = draft.trim();
    if (!name || name === shownName) return setRenaming(false);
    sending.current = true;
    setSaving(true);
    setError(null);
    try {
      const p = await api.renameProject(project.id, name);
      setShownName(p.name);
      setRenaming(false);
      load();
    } catch (e) {
      setError(describeError(e, "Couldn't rename it. Try again."));
    } finally {
      sending.current = false;
      setSaving(false);
    }
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    }
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="btn ghost project-switch"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? cardId : undefined}
        aria-label={`${shownName}, project`}
        title={shownName}
        onClick={toggle}
      >
        <span className="project-name">{shownName}</span>
        <Icon name="chevronDown" className="caret" />
      </button>
      <Popover id={cardId} anchorRef={anchor} open={open} onClose={close} label="Project">
        <div className="project-card">
          <div className="pm-current">
            <Pic p={me} />
            <div className="pm-current-text">
              {renaming ? (
                <input
                  className="input pm-rename"
                  aria-label="Project name"
                  autoFocus
                  // the old name starts selected: typing replaces it
                  onFocus={(e) => e.currentTarget.select()}
                  value={draft}
                  readOnly={saving} // not disabled: a name that can't be saved keeps the keyboard's focus
                  aria-busy={saving || undefined}
                  maxLength={NAME_LIMIT}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onKey}
                  onBlur={() => void save()}
                />
              ) : (
                <span className="pm-name">{shownName}</span>
              )}
              {fact && <span className="muted pm-fact">{fact}</span>}
              {!renaming && (
                <span className="row pm-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => {
                      setDraft(shownName);
                      setRenaming(true);
                    }}
                  >
                    Rename
                  </button>
                  {app?.reveal && me && (
                    <button type="button" className="btn ghost sm" title={me.folder} onClick={() => void app.reveal?.(me.folder)}>
                      <Icon name="folderOpen" />
                      Show in Finder
                    </button>
                  )}
                  {project.master_audio && !project.event && !project.from_event && (
                    <button type="button" className="btn ghost sm" disabled={splitting.busy} title="For a whole event: make a project for each set" onClick={splitting.split}>
                      Split into sets
                    </button>
                  )}
                  {!!carry.view?.sets.length && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => {
                        close(); // the dialog takes over from the card
                        carry.open();
                      }}
                    >
                      Use settings on other sets…
                    </button>
                  )}
                  {carry.view?.undo && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      title={`From ${carry.view.undo.from_name}`}
                      onClick={() => {
                        close();
                        carry.undoHere();
                      }}
                    >
                      {undoLabel(carry.view.undo.from_name)}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn danger sm"
                    title="Takes it off the list. Its folder and footage stay."
                    onClick={() => {
                      close(); // the confirm takes over from the card
                      setRemoving(true);
                    }}
                  >
                    Remove from BoothSync…
                  </button>
                </span>
              )}
              {(error ?? splitting.error) && (
                <span className="field-error" role="alert">
                  {error ?? splitting.error}
                </span>
              )}
            </div>
          </div>
          {list.state === "error" && <p className="muted pm-note">Couldn't load your projects.</p>}
          {others.length > 0 && (
            <div className="pm-recent">
              <p className="muted pm-head" id={`${cardId}-recent`}>
                Recent
              </p>
              <ul className="plain" aria-labelledby={`${cardId}-recent`}>
                {others.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="pm-row" disabled={gone(p)} title={gone(p) ? "Its drive isn't connected." : undefined} onClick={() => go(openPath(p))}>
                      <Pic p={p} small />
                      <span className="pm-row-name">{p.name}</span>
                      <span className="muted pm-row-when">{gone(p) ? "offline" : ago(touched(p))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="row pm-foot">
            <button type="button" className="btn ghost sm" onClick={() => go("/")}>
              <Icon name="home" />
              All projects
            </button>
            <span className="grow" />
            <button type="button" className="btn ghost sm" onClick={() => go("/?new=1")}>
              <Icon name="add" />
              New project
            </button>
          </div>
        </div>
      </Popover>
      {splitting.dialog}
      {carry.dialog}
      {removing && (
        <RemoveProjectDialog
          project={{ id: project.id, name: shownName }}
          sets={project.event?.sets.filter((s) => s.project_id).length}
          onClose={() => setRemoving(false)}
          onRemoved={() => {
            setRemoving(false);
            navigate("/");
          }}
        />
      )}
    </>
  );
}
