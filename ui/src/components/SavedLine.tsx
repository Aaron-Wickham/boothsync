/**
 * What an export saved, in one line: "Saved #012 full set 2026-11-19 1537.xml". The line itself shows the file
 * in Finder; how to open it in Premiere is the strip's job (and this line's tooltip). A long file name wraps,
 * never truncates. `extra`: a short second fact ("+ YouTube chapters").
 */
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";

export function SavedLine({ name, onReveal, extra }: { name: string; onReveal: () => void; extra?: ReactNode }) {
  return (
    <p className="done-line saved-line" role="status" aria-label="Export result">
      <span className="ok-text">
        <Icon name="check" />
      </span>
      <button
        type="button"
        className="text-link saved-file"
        aria-label={`Saved ${name}, show in Finder`}
        title="Show in Finder. In Premiere, use Import in the File menu and pick this file."
        onClick={onReveal}
      >
        <span>Saved </span>
        <span className="file-name">{name}</span>
      </button>
      {extra}
    </p>
  );
}
