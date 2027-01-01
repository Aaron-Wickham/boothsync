import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/client";
import { FilmedTiles, type Filmed } from "../../components/FilmedTiles";
import { describeError } from "../../lib/errors";
import { folderBase, homeShort, NAME_LIMIT, projectFolder } from "../../lib/path";
import { useFolderDrop } from "../../lib/useFolderDrop";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/Field";

/**
 * New project: one set or a whole event (`start` is the one picked first), then its folder (whose name becomes
 * the project's, and Import sorts it straight away), then the name, then where the project is saved. Only the name is needed to create one.
 */
export default function NewProjectDialog({ start, onClose }: { start: Filmed; onClose: () => void }) {
  const navigate = useNavigate();
  const formId = useId();
  const [kind, setKind] = useState<Filmed>(start);
  const [name, setName] = useState("");
  const [setDir, setSetDir] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | undefined>();
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [picking, setPicking] = useState<"set" | "save" | null>(null);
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

  /** the set's or the event's folder: its name fills the Name unless one was typed */
  const takeFolder = (path: string) => {
    setSetDir(path);
    setName((cur) => (cur.trim() ? cur : folderBase(path)));
  };

  async function pick(which: "set" | "save") {
    setError(null);
    setPicking(which);
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) {
        if (which === "set") takeFolder(paths[0]);
        else setFolder(paths[0]);
      }
    } catch (e) {
      setError(describeError(e, "The folder picker failed."));
    } finally {
      setPicking(null);
    }
  }

  const { over, zone } = useFolderDrop({
    off: busy,
    onError: setError,
    onFolder: (path) => {
      setError(null);
      takeFolder(path);
    },
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const project = await api.createProject(name.trim(), folder, kind === "event");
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
      title="What did you film?"
      onClose={onClose}
      dismissible={!busy && name === "" && !setDir}
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={noName} busy={busy} busyLabel="Creating…" title={noName ? "Give the project a name to create it." : undefined}>
            Create {kind}
          </Button>
        </>
      }
    >
      <form id={formId} className="stack new-project" onSubmit={submit}>
        <FilmedTiles value={kind} onChange={setKind} />
        <div
          className={`new-project-drop${over ? " over" : ""}${setDir ? " chosen" : ""}`}
          {...zone}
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
                <span>Drop the {kind} folder here, or</span>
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
              title={`The ${kind}'s name, for example Friday at Panorama Bar`}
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
