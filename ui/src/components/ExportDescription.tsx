/**
 * A YouTube description ready to paste: the set's name, the tracklist with its times and the user's own lines
 * (kept for the next set too). Copy stays in view when the section is folded.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { ExportDescription as Description } from "../api/types";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Section } from "../ui/Section";
import { useToast } from "../ui/Toast";

export function ExportDescription({ description, onNote, onSave, saving, disabled }: {
  description: Description;
  onNote: (note: string) => void;
  onSave: () => void;
  saving?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const toast = useToast();
  const [note, setNote] = useState(description.note);
  useEffect(() => setNote(description.note), [description.note]);
  // typed text is saved when the panel goes away too
  const latest = useRef({ note, saved: description.note, onNote });
  latest.current = { note, saved: description.note, onNote };
  const commit = () => {
    const l = latest.current;
    if (l.note !== l.saved) l.onNote(l.note);
  };
  useEffect(() => () => commit(), []);
  const [byHand, setByHand] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!byHand) return;
    box.current?.focus();
    box.current?.select();
  }, [byHand]);
  const copy = () => {
    const write = navigator.clipboard?.writeText(description.text) ?? Promise.reject(new Error("no clipboard"));
    write.then(
      () => {
        setByHand(false);
        toast("Description copied");
      },
      () => {
        setByHand(true);
        toast("Couldn't copy. Select the text and copy it.");
      },
    );
  };
  const over = description.length - description.max;
  return (
    <Section
      title="YouTube description"
      tip="The set’s name, the tracklist with its times, and your own lines"
      collapsible
      defaultOpen={false}
      storageKey="boothsync:export-description"
      hold={byHand}
      action={
        <Button variant="ghost" size="sm" aria-label="Copy the description" onClick={copy}>
          <Icon name="copy" />
          Copy
        </Button>
      }
    >
      <textarea ref={box} className="input description-text" aria-label="Description" readOnly rows={8} value={description.text} />
      {over > 0 && <p className="field-error">{`${over} characters too long for YouTube`}</p>}
      <div className="field">
        <label htmlFor={id}>Your links and credits</label>
        <textarea id={id} className="input description-note" rows={3} maxLength={4000} placeholder="Instagram, SoundCloud, who filmed it" value={note} disabled={disabled} onChange={(e) => setNote(e.target.value)} onBlur={commit} />
      </div>
      <Button busy={saving} busyLabel="Saving…" disabled={disabled} onClick={onSave}>
        Save as a text file
      </Button>
    </Section>
  );
}
