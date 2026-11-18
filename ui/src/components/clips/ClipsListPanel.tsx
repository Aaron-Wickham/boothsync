/**
 * The Clips step's side panel with no clip open (spec §5.1): the list, "+ Add a clip for every drop", which clips
 * Export all leaves out and why, and the one amber button. With a clip open, `ClipPanel` stands in.
 */
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { addEveryDropError, addEveryDropText, exportableClips, leftOutLine, NO_DROPS_YET, NOTHING_TO_EXPORT } from "../../lib/clipsStep";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { Why } from "../EditControls";
import { ClipsExportOutcome, useClipsExport } from "./ClipsExport";

interface Props {
  projectId: string;
  hook: ClipsHook;
  /** engine lost: adds and exports wait, with this reason */
  blocked: string | null;
  say: (text: string) => void;
  /** another panel on screen holds the amber (Re-run analysis): this one's primary goes plain */
  quiet?: boolean;
  /** the clip list (`ClipList`) */
  children: ReactNode;
}

export function ClipsListPanel({ projectId, hook, blocked, say, quiet = false, children }: Props) {
  const uid = useId();
  const exp = useClipsExport(projectId, hook);
  const [adding, setAdding] = useState(false);
  /** the last "Add a clip for every drop" when it needs more than a spoken line: refused, or the set has no drops */
  const [addNote, setAddNote] = useState<{ text: string; failed: boolean } | null>(null);

  const clips = hook.clips;
  const ready = hook.status === "ready";
  const goes = exportableClips(clips);
  const leftOut = clips.flatMap((c) => {
    const line = leftOutLine(c);
    return line ? [{ id: c.id, line }] : [];
  });
  const blockedId = blocked ? `${uid}-blocked` : undefined;
  const noneId = !goes.length ? `${uid}-none` : undefined;

  const addEvery = async () => {
    setAdding(true);
    setAddNote(null);
    const ok = await hook.addEveryDrop();
    setAdding(false);
    const out = hook.lastOutcome();
    if (!ok) return setAddNote({ text: addEveryDropError(out.error), failed: true });
    const words = addEveryDropText(out.added, out.clips);
    if (words === NO_DROPS_YET) setAddNote({ text: words, failed: false });
    if (words) say(words);
  };

  const addButton = (
    <Button variant={clips.length || quiet ? "secondary" : "primary"} busy={adding} busyLabel="Adding…" disabled={!!blocked} aria-describedby={blockedId} onClick={() => void addEvery()}>
      + Add a clip for every drop
    </Button>
  );

  return (
    <section className="panel edit-panel clips-panel" aria-label="Clips">
      <div className="panel-head">
        <h2 className="grow side-title" tabIndex={-1}>
          Clips
        </h2>
        {clips.length > 0 && <span className="muted mono">{clips.length === 1 ? "1 clip" : `${clips.length} clips`}</span>}
      </div>
      <div className="panel-body clips-body">
        <p className="muted clips-intro">Vertical Reels and TikToks, 15 to 60 s. Each has its own length, cuts and Motion: changing one never changes your full set.</p>
        {children}
        {ready && blocked && <Why id={blockedId!}>{blocked}</Why>}
        {ready && (
          <div className="clips-add stack-tight">
            {addButton}
            {addNote?.failed && (
              <p className="save-state danger-text" role="alert">
                {addNote.text}
              </p>
            )}
            {addNote && !addNote.failed && (
              <p className="muted clips-note">
                {addNote.text}{" "}
                <Link className="next-step-link" to={`/p/${projectId}/drops`}>
                  Go to Drops
                </Link>
              </p>
            )}
          </div>
        )}
        {ready && clips.length > 0 && (
          <div className="export-foot clips-foot stack-tight">
            <p className="muted clips-note">One Premiere file, one 1080×1920 sequence per clip.</p>
            {leftOut.length > 0 && (
              <ul className="clips-left-out muted" aria-label="Left out">
                {leftOut.map((l) => (
                  <li key={l.id}>{l.line}</li>
                ))}
              </ul>
            )}
            <ClipsExportOutcome projectId={projectId} exp={exp} named={leftOut.map((l) => l.id)} />
            {noneId && <Why id={noneId}>{NOTHING_TO_EXPORT}</Why>}
            <Button
              variant={quiet ? "secondary" : "primary"}
              size="lg"
              className="export-go"
              busy={!!exp.exporting}
              busyLabel="Exporting…"
              disabled={!goes.length || !!blocked}
              aria-describedby={[blockedId, noneId].filter(Boolean).join(" ") || undefined}
              onClick={() => void exp.run("all")}
            >
              {`Export all clips (${goes.length})`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
