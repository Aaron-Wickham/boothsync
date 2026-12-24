/**
 * The Clips step's side panel with no clip open (spec §5.1): the list, "+ Add a clip for every drop", which clips
 * Export all leaves out and why, and the one accent button. With a clip open, `ClipPanel` stands in.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { readStored, writeNow } from "../../lib/storage";
import { Link } from "react-router-dom";
import { addEveryDropError, addEveryDropText, exportableClips, leftOutLine, NO_DROPS_YET, NOTHING_TO_EXPORT } from "../../lib/clipsStep";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { MenuButton } from "../../ui/Menu";
import { Panel } from "../../ui/Panel";
import { Why } from "../EditControls";
import { ClipsExportOutcome, RenderAllStatus, useClipsExport } from "./ClipsExport";
import { useRenders } from "../../lib/useRenders";
import { useRevealExport } from "../ExportPanel";

interface Props {
  projectId: string;
  hook: ClipsHook;
  /** engine lost: adds and exports wait, with this reason */
  blocked: string | null;
  say: (text: string) => void;
  /** another panel on screen holds the accent (Re-run analysis): this one's primary goes plain */
  quiet?: boolean;
  /** the clip list (`ClipList`) */
  children: ReactNode;
}

export function ClipsListPanel({ projectId, hook, blocked, say, quiet = false, children }: Props) {
  const uid = useId();
  const exp = useClipsExport(projectId, hook);
  const renders = useRenders(projectId);
  const reveal = useRevealExport(projectId);
  /** the clips the last Render all started */
  const [rendering, setRendering] = useState<string[]>([]);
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

  // The first visit with no clips makes one for every drop. It counts as done only once clips were made (deleting
  // them all later is the user's call); a try that fails or finds no drops says nothing and waits for the next visit.
  const autoKey = `boothsync:clips-auto:${projectId}`;
  const tried = useRef(false);
  const autoRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    autoRef.current = async () => {
      setAdding(true);
      const ok = await hook.addEveryDrop().catch(() => false);
      setAdding(false);
      const out = hook.lastOutcome();
      if (!ok) return;
      // no drops in the set yet: say where to go (not an error), and try again next visit
      if (addEveryDropText(out.added, out.clips) === NO_DROPS_YET) return setAddNote({ text: NO_DROPS_YET, failed: false });
      if (!Array.isArray(out.added) || !out.added.length) return;
      writeNow(autoKey, true);
      const words = addEveryDropText(out.added, out.clips);
      if (words) say(words);
    };
  });
  useEffect(() => {
    if (!ready || clips.length || blocked || tried.current || readStored(autoKey) === true) return;
    tried.current = true;
    void autoRef.current();
  }, [ready, clips.length, blocked, autoKey]);

  const addButton = (
    <Button variant={clips.length || quiet ? "secondary" : "primary"} busy={adding} busyLabel="Adding…" disabled={!!blocked} aria-describedby={blockedId} onClick={() => void addEvery()}>
      Add a clip for every drop
    </Button>
  );

  const noteIds = [blockedId, noneId].filter(Boolean).join(" ") || undefined;
  const foot = ready && clips.length > 0 && (
    <>
      <div className="export-foot-info group">
        {leftOut.length > 0 && (
          <ul className="group t-caption" aria-label="Left out">
            {leftOut.map((l) => (
              <li key={l.id}>{l.line}</li>
            ))}
          </ul>
        )}
        <ClipsExportOutcome projectId={projectId} exp={exp} named={leftOut.map((l) => l.id)} crowdOn={hook.crowd.level !== "off"} />
        <RenderAllStatus keys={rendering} renders={renders} onReveal={reveal} />
        {noneId && <Why id={noneId}>{NOTHING_TO_EXPORT}</Why>}
      </div>
      <Button
        variant={quiet ? "secondary" : "primary"}
        size="lg"
        busy={!!exp.exporting}
        busyLabel="Exporting…"
        disabled={!goes.length || !!blocked}
        aria-describedby={noteIds}
        title="One Premiere file, one 1080×1920 sequence per clip"
        onClick={() => void exp.run("all")}
      >
        Export all to Premiere
      </Button>
      <Button
        busy={rendering.some((k) => renders.active(k) || renders.state(k).starting)}
        busyLabel="Saving…"
        disabled={!goes.length || !!blocked}
        aria-describedby={noteIds}
        title="One 1080×1920 MP4 per clip, from your original files"
        onClick={() => {
          const ids = goes.map((c) => c.id);
          setRendering(ids);
          ids.forEach((k) => void renders.start(k));
        }}
      >
        Save all as MP4
      </Button>
    </>
  );

  return (
    <Panel
      className="edit-panel clips-panel"
      title="Clips"
      icon="clips"
      count={clips.length > 0 ? clips.length : undefined}
      actions={
        ready &&
        clips.length > 0 && <MenuButton label="Clips actions" trigger="more" singleIcon="add" disabled={!!blocked || adding} items={[{ label: adding ? "Adding…" : "Add a clip for every drop", onSelect: () => void addEvery() }]} />
      }
      foot={foot}
    >
      {children}
      {ready && blocked && <Why id={blockedId!}>{blocked}</Why>}
      {ready && (!clips.length || addNote) && (
        <div className="group">
          {!clips.length && addButton}
          {addNote?.failed && (
            <p className="save-state danger-text" role="alert">
              {addNote.text}
            </p>
          )}
          {addNote && !addNote.failed && (
            <p className="t-label">
              {addNote.text}{" "}
              <Link className="next-step-link" to={`/p/${projectId}/drops`}>
                Go to Drops
              </Link>
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
