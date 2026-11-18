/**
 * The Export panel's YouTube chapters (spec §5.4): one line per song, its time in the video and its name. Copy puts
 * the engine's exact text on the clipboard; a name typed here is the song map's own rename (one Undo step), so the
 * list, the song map, the markers and the .txt all follow it. The list refetches with the export view.
 */
import { useId } from "react";
import type { Chapters } from "../api/types";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { NameField } from "./NameField";

export interface ExportChaptersProps {
  chapters: Chapters;
  /** rename the song at this index (edits.renameSong's index); "" = back to "Song N" */
  onRename: (songIndex: number, name: string) => void;
  /** why names can't be changed now (engine away, the map out of date); null = they can */
  off: string | null;
}

export function ExportChapters({ chapters, onRename, off }: ExportChaptersProps) {
  const toast = useToast();
  const why = useId();
  const copy = () => {
    const write = navigator.clipboard?.writeText(chapters.text) ?? Promise.reject(new Error("no clipboard"));
    write.then(
      () => toast("Chapters copied"),
      () => toast("Couldn't copy. Select the list and copy it."),
    );
  };
  return (
    <div className="export-section export-chapters stack-tight">
      <div className="row">
        <h3 className="side-sub grow">YouTube chapters</h3>
        <Button size="sm" onClick={copy}>
          Copy
        </Button>
      </div>
      <p className="muted help">For your YouTube description. Times count from the video's Start.</p>
      {chapters.notes.map((n) => (
        <p key={n} className="muted">
          {n}
        </p>
      ))}
      <ol className="export-chapter-list" aria-label="YouTube chapters">
        {chapters.lines.map((l) => (
          <li key={l.song_index} className="export-chapter">
            <span className="mono export-chapter-time">{l.time}</span>
            <NameField
              name={l.named ? l.title : null}
              placeholder={l.named ? `Song ${l.song_index + 1}` : l.title}
              ariaLabel={`Chapter at ${l.time} name`}
              disabled={off !== null}
              describedBy={off ? why : undefined}
              onSave={(v) => {
                if (off === null) onRename(l.song_index, v);
              }}
            />
          </li>
        ))}
      </ol>
      {off && (
        <p id={why} className="muted disabled-reason">
          {off}
        </p>
      )}
    </div>
  );
}
