/**
 * What the Export step shows once a file is written: "✓ Exported", the file's name (wraps, never cut), then the
 * hand-off to Premiere. With Premiere on this Mac, Open in Premiere is the amber button, Show in Finder plain, and a
 * short list of what the file holds (the sequence, its markers, the YouTube chapters to copy). Without it, Show in
 * Finder is the amber button and one line says how to bring the file in on the editing Mac.
 */
import type { ExportResult, PremiereInfo } from "../api/types";
import { fileName, markersText, sequenceText } from "../lib/exportPanel";
import { Button } from "../ui/Button";

export interface ExportHandoffProps {
  /** the exported XML */
  path: string;
  /** this session's export answer, for the facts; null after a reload (the facts aren't kept) */
  result: ExportResult | null;
  /** Premiere on this Mac; null while the engine hasn't said (treated as not installed) */
  premiere: PremiereInfo | null;
  /** copy the YouTube chapters; absent when there are none */
  onCopyChapters?: () => void;
  onOpen: () => void;
  onReveal: () => void;
}

export function ExportHandoff({ path, result, premiere, onCopyChapters, onOpen, onReveal }: ExportHandoffProps) {
  const name = fileName(path);
  const installed = !!premiere?.installed;
  const markers = result?.markers ? markersText(result.markers) : null;
  return (
    <div className="export-handoff stack-tight" role="group" aria-label="Export result">
      <p className="ok-text export-handoff-done" role="status">
        ✓ Exported
      </p>
      <p className="mono export-handoff-file">{name}</p>
      {installed ? (
        <>
          <div className="row export-handoff-actions">
            <Button variant="primary" title={premiere?.name ? `Open in ${premiere.name}` : undefined} onClick={onOpen}>
              Open in Premiere
            </Button>
            <Button onClick={onReveal}>Show in Finder</Button>
          </div>
          {(result?.sequence || markers || onCopyChapters) && (
            <dl className="facts export-facts">
              {result?.sequence && (
                <div className="fact">
                  <dt>Sequence</dt>
                  <dd>{sequenceText(result.sequence)}</dd>
                </div>
              )}
              {markers && (
                <div className="fact">
                  <dt>Markers</dt>
                  <dd>{markers}</dd>
                </div>
              )}
              {onCopyChapters && (
                <div className="fact export-fact-youtube">
                  <dt>YouTube</dt>
                  <dd className="grow">Chapters for the description</dd>
                  <dd>
                    <Button size="sm" aria-label="Copy YouTube chapters" onClick={onCopyChapters}>
                      Copy
                    </Button>
                  </dd>
                </div>
              )}
            </dl>
          )}
          <p className="muted">Changed something? Export again: each export is a new file.</p>
        </>
      ) : (
        <>
          <div className="row export-handoff-actions">
            <Button variant="primary" onClick={onReveal}>
              Show in Finder
            </Button>
          </div>
          <p className="muted">On the editing Mac: Premiere › File › Import, then pick this file.</p>
        </>
      )}
    </div>
  );
}
