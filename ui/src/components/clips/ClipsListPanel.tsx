/**
 * The Clips step's side panel with no clip open (spec §5.1): the list, "+ Add a clip for every drop", which clips
 * Export all leaves out and why, and the one amber button. With a clip open, `ClipOpenPanel` stands in.
 */
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { Clip, ClipsExportResult } from "../../api/types";
import { addEveryDropText, clipLengthLine, clipsExportErrorText, exportableClips, leftOutLine } from "../../lib/clipsStep";
import { fileName } from "../../lib/exportPanel";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Notice";
import { useToast } from "../../ui/Toast";
import { useRevealExport } from "../ExportPanel";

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
  const toast = useToast();
  const reveal = useRevealExport(projectId);
  const [adding, setAdding] = useState(false);
  const [addFailed, setAddFailed] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ClipsExportResult | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const clips = hook.clips;
  const ready = hook.status === "ready";
  const goes = exportableClips(clips);
  const leftOut = clips.flatMap((c) => {
    const line = leftOutLine(c);
    return line ? [{ id: c.id, line }] : [];
  });
  // the engine's own skips that the list above did not already name (it changed under the export)
  const moreSkipped = result ? result.skipped.filter((s) => !leftOut.some((l) => l.id === s.id)) : [];

  const addEvery = async () => {
    if (blocked) return say(blocked);
    setAdding(true);
    setAddFailed(false);
    const ok = await hook.addEveryDrop();
    setAdding(false);
    if (!ok) return setAddFailed(true);
    const added = hook.lastOutcome().added;
    say(addEveryDropText(Array.isArray(added) ? added.length : 0));
  };

  const exportAll = async () => {
    if (blocked) return say(blocked);
    setExporting(true);
    setFailed(null);
    try {
      const r = await api.exportClips(projectId, "all");
      setResult(r);
      toast(`Exported: ${fileName(r.path)}`);
      void hook.refetch(); // each exported clip's state is now Exported
    } catch (e) {
      setFailed(clipsExportErrorText(e));
    } finally {
      setExporting(false);
    }
  };

  const addButton = (
    <Button variant={clips.length || quiet ? "secondary" : "primary"} busy={adding} busyLabel="Adding…" disabled={!!blocked} onClick={() => void addEvery()}>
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
        {ready && (
          <div className="clips-add stack-tight">
            {addButton}
            {addFailed && (
              <p className="save-state danger-text" role="alert">
                Couldn't add the clips. Try again.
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
            {result && (
              <div className="export-result stack-tight" role="status" aria-label="Export result">
                <p className="row">
                  <span className="ok-text" aria-hidden="true">
                    ✓
                  </span>
                  <span>
                    Saved <span className="mono">{fileName(result.path)}</span>
                  </span>
                </p>
                <p className="muted">In Premiere: File › Import, then pick this file.</p>
                {moreSkipped.map((s) => (
                  <p key={s.id} className="muted">{`“${s.name}” is left out (${s.reason}).`}</p>
                ))}
                <div className="row">
                  <Button size="sm" onClick={() => reveal(result.path)}>
                    Show in Finder
                  </Button>
                </div>
              </div>
            )}
            {result?.warnings.map((w) => (
              <Notice key={w} tone="warning">
                {w}
              </Notice>
            ))}
            {failed && <Notice tone="error">{failed}</Notice>}
            <Button variant={quiet ? "secondary" : "primary"} size="lg" className="export-go" busy={exporting} busyLabel="Exporting…" disabled={!goes.length || !!blocked} onClick={() => void exportAll()}>
              {`Export all clips (${goes.length})`}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** One clip open (/p/:id/clips/:clipId): its name and length, and the way back to the list. */
export function ClipOpenPanel({ projectId, clip, loading }: { projectId: string; clip: Clip | null; loading: boolean }) {
  return (
    <section className="panel edit-panel clips-panel" aria-label="Clip">
      <div className="panel-head">
        <Link className="next-step-link" to={`/p/${projectId}/clips`}>
          ‹ All clips
        </Link>
      </div>
      <div className="panel-body stack-tight">
        {clip ? (
          <>
            <h2 className="side-title" tabIndex={-1}>
              {clip.name}
            </h2>
            <p className="muted mono-times">{clipLengthLine(clip)}</p>
          </>
        ) : (
          !loading && <p className="muted">This clip is gone. It may have been deleted.</p>
        )}
      </div>
    </section>
  );
}
