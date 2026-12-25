import { useEffect, useId, useRef, useState } from "react";
import type { Clip } from "../../api/types";
import { NAME_TOO_LONG, renameFailure } from "../../lib/clipBank";
import { cleanClipName, CLIP_NAME_MAX } from "../../lib/clips";
import { fmtShort } from "../../lib/songMap";
import type { ClipsHook } from "../../lib/useClips";

/** The automatic name a blank field returns to: a drop clip's "{song} · Drop n", a range clip's time range. */
const blankHelp = (c: Clip, autoName: string) => (c.source === "drop" ? `${autoName} if left empty.` : `${fmtShort(c.start)}–${fmtShort(c.end)} if left empty.`);

/** A clip's name, being typed: ↵ or leaving the field saves, Esc gives up. It grows to a second line, so a long name shows whole. */
export function RenameField({ clip, autoName, hook, say = () => {}, onDone }: { clip: Clip; autoName: string; hook: ClipsHook; say?: (t: string) => void; onDone: (saved: boolean) => void }) {
  const [value, setValue] = useState(clip.name);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const skip = useRef(false);
  const id = useId();
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const commit = async () => {
    const clean = cleanClipName(value);
    if (!clean) return setErr(NAME_TOO_LONG);
    if (clean.name === null ? clip.auto_name : clean.name === clip.name) return onDone(false);
    const ok = await hook.rename(clip.id, clean.name);
    const out = hook.lastOutcome();
    if (!ok) return setErr(renameFailure(out.error) === NAME_TOO_LONG ? NAME_TOO_LONG : "Not saved. Press Return to try again.");
    say(`Renamed clip to ${out.clips.find((c) => c.id === clip.id)?.name ?? value.trim()}.`);
    onDone(true);
  };
  return (
    <div className="group clip-rename">
      <textarea
        ref={input}
        className="input name-input"
        rows={1}
        aria-label="Clip name"
        aria-describedby={err ? `${id}-e` : `${id}-h`}
        aria-invalid={err ? true : undefined}
        value={value}
        maxLength={CLIP_NAME_MAX}
        placeholder={clip.source === "drop" ? autoName : `${fmtShort(clip.start)}–${fmtShort(clip.end)}`}
        onChange={(e) => {
          setValue(e.target.value.replace(/\n/g, " "));
          setErr(null);
        }}
        onBlur={() => {
          if (skip.current) skip.current = false;
          else void commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            skip.current = true;
            void commit().then(() => (skip.current = false));
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            skip.current = true;
            onDone(false);
          }
        }}
      />
      {err ? (
        <p id={`${id}-e`} className="save-state danger-text" role="alert">
          {err}
        </p>
      ) : (
        <p id={`${id}-h`} className="t-caption">
          {blankHelp(clip, autoName)}
        </p>
      )}
    </div>
  );
}
