import { useId, useState, type Ref } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import { FilmedPicture, type Filmed } from "../../components/FilmedTiles";
import { describeError } from "../../lib/errors";
import { folderBase } from "../../lib/path";
import { useFolderDrop } from "../../lib/useFolderDrop";
import { Icon } from "../../ui/Icon";
import { StatusDot } from "../../ui/StatusDot";

const WAYS: { kind: Filmed; name: string; facts: string[] }[] = [
  { kind: "set", name: "One set", facts: ["One DJ set, start to finish", "You get one project to edit"] },
  { kind: "event", name: "A whole event", facts: ["Several sets in one long recording", "You mark the sets and get a project for each"] },
];

/** One way in: what goes in and comes out, and its folder, picked or dropped. */
function Way({ kind, name, facts, off, busy, error, onChoose, onFolder, onError }: (typeof WAYS)[number] & { off: boolean; busy: "pick" | "make" | null; error: string | null; onChoose: () => void; onFolder: (path: string) => void; onError: (words: string) => void }) {
  const id = useId();
  const { over, zone } = useFolderDrop({ off, onFolder, onError });
  return (
    <section className={`welcome-way${over ? " over" : ""}`} aria-labelledby={id} {...zone}>
      <h2 id={id}>{name}</h2>
      <FilmedPicture of={kind} />
      <ul className="welcome-facts">
        {facts.map((f) => (
          <li key={f}>
            <Icon name="check" />
            {f}
          </li>
        ))}
      </ul>
      <div className="welcome-go">
        <button type="button" className="btn primary lg" disabled={off} onClick={onChoose}>
          {busy === "pick" ? "Waiting for Finder…" : busy === "make" ? "Making the project…" : `Choose ${kind} folder…`}
        </button>
        <span className="muted">or drop it here</span>
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * The first launch: no projects yet. One question, and its two answers side by side, each with its own folder button
 * and drop: the project is made from the folder, named after it, and Import sorts it. Under them an empty project,
 * for anyone whose files aren't in one folder.
 */
export default function Welcome({ lost, onEmpty, onOpen, emptyRef }: { lost: boolean; onEmpty: () => void; onOpen: () => void; emptyRef: Ref<HTMLButtonElement> }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<{ kind: Filmed; at: "pick" | "make" } | null>(null);
  const [error, setError] = useState<{ kind: Filmed; words: string } | null>(null);

  async function start(kind: Filmed, path: string) {
    setBusy({ kind, at: "make" });
    setError(null);
    try {
      const project = await api.createProject(folderBase(path) || `My ${kind}`, undefined, kind === "event");
      navigate(`/p/${project.id}/import`, { state: { setFolder: path } });
    } catch (e) {
      setError({
        kind,
        words:
          e instanceof ApiError && e.status === 409
            ? "There's already a project with that name. Start an empty project and name it."
            : describeError(e, "Couldn't make the project. Try again."),
      });
      setBusy(null);
    }
  }
  async function choose(kind: Filmed) {
    setError(null);
    setBusy({ kind, at: "pick" });
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) return void (await start(kind, paths[0]));
    } catch (e) {
      setError({ kind, words: describeError(e, "The folder picker failed.") });
    }
    setBusy(null);
  }

  return (
    <main className="welcome">
      <div className="welcome-head">
        <h1>What did you film?</h1>
        <p className="muted">Both start with the folder that has your music and cameras.</p>
      </div>
      <div className="welcome-ways">
        {WAYS.map((w) => (
          <Way
            key={w.kind}
            {...w}
            off={lost || busy !== null}
            busy={busy?.kind === w.kind ? busy.at : null}
            error={error?.kind === w.kind ? error.words : null}
            onChoose={() => void choose(w.kind)}
            onFolder={(path) => void start(w.kind, path)}
            onError={(words) => setError({ kind: w.kind, words })}
          />
        ))}
      </div>
      <div className="welcome-foot">
        <p>Not sure? Pick either one. You can switch after importing.</p>
        <div className="row">
          <button ref={emptyRef} type="button" className="btn ghost sm" disabled={lost} aria-keyshortcuts="N" onClick={onEmpty}>
            Start an empty project
          </button>
          <button type="button" className="btn ghost sm" disabled={lost} title="A BoothSync project that's already on this Mac or a drive" onClick={onOpen}>
            Open a project folder…
          </button>
        </div>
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
