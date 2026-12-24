/**
 * The Export panel's YouTube chapters (spec §5.4): one line per song, its time in the video and its name. Copy puts
 * the engine's exact text on the clipboard; a name typed here is the song map's own rename (one Undo step), so the
 * list, the song map, the markers and the .txt all follow it. The list refetches with the export view.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Chapters } from "../api/types";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { useToast } from "../ui/Toast";
import { NameField } from "./NameField";

export interface ExportChaptersProps {
  chapters: Chapters;
  /** the video's title, with its own Copy */
  videoTitle?: string;
  /** rename the song at this index (edits.renameSong's index); "" = back to "Song N" */
  onRename: (songIndex: number, name: string) => void;
  /** why names can't be changed now (engine away, the map out of date); null = they can */
  off: string | null;
  /** the panel's shared Copy (useChaptersCopy); without it the list keeps its own */
  copier?: ChaptersCopy;
}

const HELP = "For your YouTube description. Times count from the video's Start.";
/** chapters shown before "Show N more" */
const SHOWN = 3;

/** Copy for the chapters: the list's own button and the export result's share one, so a refused Copy from either opens the list's text box. */
export interface ChaptersCopy {
  copy: () => void;
  /** a Copy was refused: the list shows the text to copy by hand (until a Copy works) */
  byHand: boolean;
  /** how many Copies were refused: each one selects the text box again */
  refusals: number;
}

/** Puts the engine's exact chapters text on the clipboard and says so in a toast. */
export function useChaptersCopy(text: string): ChaptersCopy {
  const toast = useToast();
  const [byHand, setByHand] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const copy = useCallback(() => {
    const write = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"));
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
  }, [text, toast]);
  return { copy, byHand, refusals };
}

export function ExportChapters({ chapters, videoTitle, onRename, off, copier }: ExportChaptersProps) {
  const why = useId();
  const own = useChaptersCopy(chapters.text);
  const toast = useToast();
  const copyTitle = () => {
    const write = navigator.clipboard?.writeText(videoTitle ?? "") ?? Promise.reject(new Error("no clipboard"));
    write.then(
      () => toast("Title copied"),
      () => toast("Couldn't copy the title."),
    );
  };
  // a refused Copy: the text in a read-only box, selected, so ⌘C works at once (until a Copy works)
  const { copy, byHand, refusals } = copier ?? own;
  const [more, setMore] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!refusals) return;
    box.current?.focus();
    box.current?.select();
  }, [refusals]);
  return (
    <Section
      className="export-chapters"
      title="YouTube chapters"
      tip={HELP}
      action={
        <Button variant="ghost" size="sm" onClick={copy}>
          <Icon name="copy" />
          Copy
        </Button>
      }
    >
      <p className="sr-only">{HELP}</p>
      {videoTitle && (
        <Row label="Title" aligned>
          <span className="t-label chapter-video-title">{videoTitle}</span>
          <Button variant="ghost" size="sm" aria-label="Copy the title" title="Copy the title" onClick={copyTitle}>
            <Icon name="copy" />
          </Button>
        </Row>
      )}
      {chapters.notes.map((n, i) => (
        <p key={i} className="t-caption">
          {n}
        </p>
      ))}
      <ol className="export-chapter-list" aria-label="YouTube chapters">
        {(more ? chapters.lines : chapters.lines.slice(0, SHOWN)).map((l) => (
          <li key={l.song_index} className="export-chapter">
            <span className="t-data export-chapter-time">{l.time}</span>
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
        <Button aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? "Show fewer" : `Show ${chapters.lines.length - SHOWN} more`}
        </Button>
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
        <p id={why} className="t-caption disabled-reason">
          {off}
        </p>
      )}
    </Section>
  );
}
