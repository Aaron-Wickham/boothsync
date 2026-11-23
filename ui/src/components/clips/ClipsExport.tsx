/**
 * The clips export, shared by the list (Export all clips) and one clip open (Export this clip, Export all clips):
 * running it, and what it saved as on the Export step ("✓ Saved {file}", In Premiere: File › Import, Show in Finder),
 * the clips it left out, the engine's warnings, or a failure with Details.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import type { ClipsExportResult } from "../../api/types";
import { clipsChangedSince, clipsExportErrorText, skippedLine } from "../../lib/clipsStep";
import { fileName, type ErrorWords } from "../../lib/exportPanel";
import type { ClipsHook } from "../../lib/useClips";
import { savedFiles } from "../../lib/exportExtras";
import type { Renders } from "../../lib/useRenders";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import { ProgressBar } from "../JobProgress";
import { ErrorLine, useRevealExport } from "../ExportPanel";
import { ExportWarnings, SavedFiles } from "../ExportPanelOut";
import { SavedLine } from "../SavedLine";

export interface ClipsExport {
  /** what is being exported now: every clip, or the ones asked for */
  exporting: "all" | "some" | null;
  /** the last export's answer; cleared when the next starts and when the clips change after it */
  result: ClipsExportResult | null;
  failed: ErrorWords | null;
  run: (ids: string[] | "all") => Promise<void>;
}

export function useClipsExport(projectId: string, hook: ClipsHook): ClipsExport {
  const toast = useToast();
  const [exporting, setExporting] = useState<ClipsExport["exporting"]>(null);
  const [result, setResult] = useState<ClipsExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const seen = useRef(hook.clips);
  useEffect(() => {
    if (clipsChangedSince(seen.current, hook.clips)) setResult(null);
    seen.current = hook.clips;
  }, [hook.clips]);

  const run = async (ids: string[] | "all") => {
    setExporting(ids === "all" ? "all" : "some");
    setResult(null);
    setFailed(null);
    try {
      const r = await api.exportClips(projectId, ids);
      setResult(r);
      toast(`Exported: ${fileName(r.path)}`);
      void hook.refetch(); // each exported clip's state is now Exported
    } catch (e) {
      setFailed(clipsExportErrorText(e));
    } finally {
      setExporting(null);
    }
  };
  return { exporting, result, failed, run };
}

/** What the last export saved (and left out), or why it failed. `named`: clips the panel already says are left out. `crowdOn`: the clips carry a crowd file. */
export function ClipsExportOutcome({ projectId, exp, named = [], crowdOn = false }: { projectId: string; exp: ClipsExport; named?: string[]; crowdOn?: boolean }) {
  const reveal = useRevealExport(projectId);
  const { result, failed } = exp;
  const skipped = result ? result.skipped.filter((s) => !named.includes(s.id)) : [];
  return (
    <>
      {result && <SavedLine name={fileName(result.path)} onReveal={() => reveal(result.path)} />}
      {skipped.map((s) => (
        <p key={s.id} className="muted">
          {skippedLine(s)}
        </p>
      ))}
      {result && <SavedFiles files={savedFiles(undefined, result.posters)} onReveal={reveal} />}
      {result && crowdOn && (
        <p className="muted crowd-keep" title="The crowd sound is a file in exports/crowd: Premiere finds it beside the XML.">
          Keep the crowd folder with this file.
        </p>
      )}
      {result && <ExportWarnings warnings={result.warnings} />}
      {failed && <ErrorLine className="notice error" words={failed} />}
    </>
  );
}

/**
 * Render all: one MP4 job per clip that can go. While they run, one bar for them all ("Rendering 2 of 5") with
 * Cancel all; then "✓ 5 MP4s rendered" with Show in Finder, and a line for any that failed or stopped.
 */
export function RenderAllStatus({ keys, renders, onReveal }: { keys: string[]; renders: Renders; onReveal: (path: string) => void }) {
  if (!keys.length) return null;
  const states = keys.map((k) => renders.state(k));
  const running = states.filter((s) => s.starting || s.job?.status === "queued" || s.job?.status === "running");
  const done = states.filter((s) => s.job?.status === "done");
  const failed = states.filter((s) => s.error || s.job?.status === "failed");
  const stopped = states.filter((s) => s.job?.status === "cancelled");
  if (running.length) {
    const pct = Math.round((states.reduce((sum, s) => sum + (s.job?.status === "done" ? 1 : Math.min(1, Math.max(0, s.job?.progress ?? 0))), 0) / states.length) * 100);
    return (
      <div className="render-status stack-tight" role="group" aria-label="Render">
        <div className="row">
          <div className="progress">
            <ProgressBar pct={pct} label="Rendering MP4s" />
            <div className="progress-msg">{`Rendering ${Math.min(keys.length, done.length + 1)} of ${keys.length}`}</div>
          </div>
          <Button size="sm" variant="ghost" onClick={() => keys.forEach((k) => renders.cancel(k))}>
            Cancel all
          </Button>
        </div>
      </div>
    );
  }
  const first = done.find((s) => s.result)?.result ?? null;
  return (
    <div className="render-status stack-tight" role="group" aria-label="Render">
      {done.length > 0 && (
        <div className="row">
          <p className="render-file grow" role="status">
            <span className="ok-text">{`✓ ${done.length === 1 ? "1 MP4" : `${done.length} MP4s`} rendered`}</span>
          </p>
          {first && (
            <Button size="sm" onClick={() => onReveal(first.path)}>
              Show in Finder
            </Button>
          )}
        </div>
      )}
      {failed.length > 0 && <p className="danger-text render-file">{`${failed.length} couldn't render. Try again.`}</p>}
      {stopped.length > 0 && <p className="muted render-file">{`${stopped.length} stopped.`}</p>}
    </div>
  );
}
