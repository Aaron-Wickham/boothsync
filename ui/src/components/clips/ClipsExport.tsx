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
import { Button } from "../../ui/Button";
import { Notice } from "../../ui/Notice";
import { useToast } from "../../ui/Toast";
import { ErrorLine, useRevealExport } from "../ExportPanel";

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

/** What the last export saved (and left out), or why it failed. `named`: clips the panel already says are left out. */
export function ClipsExportOutcome({ projectId, exp, named = [] }: { projectId: string; exp: ClipsExport; named?: string[] }) {
  const reveal = useRevealExport(projectId);
  const { result, failed } = exp;
  const skipped = result ? result.skipped.filter((s) => !named.includes(s.id)) : [];
  return (
    <>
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
          {skipped.map((s) => (
            <p key={s.id} className="muted">
              {skippedLine(s)}
            </p>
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
      {failed && <ErrorLine className="notice error" words={failed} />}
    </>
  );
}
