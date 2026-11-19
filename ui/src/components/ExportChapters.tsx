/**
 * The Export panel's YouTube chapters (spec §5.4): one line per song, its time in the video and its name. Copy puts
 * the engine's exact text on the clipboard; a name typed here is the song map's own rename (one Undo step), so the
 * list, the song map, the markers and the .txt all follow it. The list refetches with the export view.
 */
import { useEffect, useId, useRef, useState } from "react";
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

const HELP = "For your YouTube description. Times count from the video's Start.";
/** chapters shown before "+N more" */
const SHOWN = 3;

export function ExportChapters({ chapters, onRename, off }: ExportChaptersProps) {
  const toast = useToast();
  const why = useId();
  // a refused Copy: the text in a read-only box, selected, so ⌘C works at once (until a Copy works)
  const [byHand, setByHand] = useState(false);
  const [more, setMore] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!refusals) return;
    box.current?.focus();
    box.current?.select();
  }, [refusals]);
  const copy = () => {
    const write = navigator.clipboard?.writeText(chapters.text) ?? Promise.reject(new Error("no clipboard"));
    write.then(
      () => {
        setByHand(false);
        toast("Chapters copied");
      },
      () => {
        setByHand(true);
        setRefusals((n) => n + 1);
        toast("Couldn't copy. Select the list and copy it.");
      },
    );
  };
  return (
    <div className="export-section export-chapters stack-tight">
      <div className="row">
        <h3 className="side-sub grow" title={HELP}>
          YouTube chapters
        </h3>
        <Button size="sm" onClick={copy}>
          Copy
        </Button>
      </div>
      <p className="sr-only">{HELP}</p>
      {chapters.notes.map((n, i) => (
        <p key={i} className="muted">
          {n}
        </p>
      ))}
      <ol className="export-chapter-list" aria-label="YouTube chapters">
        {(more ? chapters.lines : chapters.lines.slice(0, SHOWN)).map((l) => (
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
      {chapters.lines.length > SHOWN && (
        <button type="button" className="btn ghost sm export-chapters-more" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Show fewer" : `+${chapters.lines.length - SHOWN} more`}
        </button>
      )}
      {byHand && (
        <textarea
          ref={box}
          className="input mono export-chapters-text"
          aria-label="YouTube chapters text"
          readOnly
          rows={chapters.text.split("\n").filter(Boolean).length}
          value={chapters.text}
        />
      )}
      {off && (
        <p id={why} className="muted disabled-reason">
          {off}
        </p>
      )}
    </div>
  );
}
