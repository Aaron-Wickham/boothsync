/**
 * What the Export step shows once a Premiere file is written: "Exported", the file's name (wraps, never cut), then the
 * hand-off, all plain (the panel's white button is the MP4's). With Premiere on this Mac, Open in Premiere, Show in Finder and a
 * short list of what the file holds (the sequence, its markers, the YouTube chapters to copy; "each export is a new
 * file" is the button's tip, not a line here). Without it, Show in Finder and one line that says how to bring the file in on the editing Mac.
 */
import type { ExportResult, PremiereInfo } from "../api/types";
import { fileName, markersText, sequenceText } from "../lib/exportPanel";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";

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

/**
 * The same place after a Resolve / Final Cut export: "Exported", the file, Show in Finder, and where each app's File
 * menu takes it (neither can be handed the file by BoothSync).
 */
export function EditorHandoff({ path, onReveal }: { path: string; onReveal: () => void }) {
  return (
    <div className="export-handoff group" role="group" aria-label="Export result">
      <p className="ok-text done-line" role="status">
        <Icon name="check" />
        Exported
      </p>
      <p className="t-caption file-name">{fileName(path)}</p>
      <div className="btn-row">
        <Button onClick={onReveal}>Show in Finder</Button>
      </div>
      <p className="t-caption">In Resolve: File, Import, Timeline.</p>
      <p className="t-caption">In Final Cut: File, Import, XML.</p>
    </div>
  );
}

export function ExportHandoff({ path, result, premiere, onCopyChapters, onOpen, onReveal }: ExportHandoffProps) {
  const name = fileName(path);
  const installed = !!premiere?.installed;
  const markers = result?.markers ? markersText(result.markers) : null;
  return (
    <div className="export-handoff group" role="group" aria-label="Export result">
      <p className="ok-text done-line" role="status">
        <Icon name="check" />
        Exported
      </p>
      <p className="t-caption file-name">{name}</p>
      {installed ? (
        <>
          <div className="btn-row">
            <Button title={premiere?.name ? `Open in ${premiere.name}` : undefined} onClick={onOpen}>
              Open in Premiere
            </Button>
            <Button onClick={onReveal}>Show in Finder</Button>
          </div>
          {(result?.sequence || markers || onCopyChapters) && (
            <div className="group">
              {result?.sequence && <Row label="Sequence">{sequenceText(result.sequence)}</Row>}
              {markers && <Row label="Markers">{markers}</Row>}
              {onCopyChapters && (
                <Row label="YouTube chapters">
                  <Button size="sm" aria-label="Copy YouTube chapters" onClick={onCopyChapters}>
                    <Icon name="copy" />
                    Copy
                  </Button>
                </Row>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="btn-row">
            <Button onClick={onReveal}>Show in Finder</Button>
          </div>
          <p className="t-caption">On the editing Mac, use Import in Premiere's File menu and pick this file.</p>
        </>
      )}
    </div>
  );
}
