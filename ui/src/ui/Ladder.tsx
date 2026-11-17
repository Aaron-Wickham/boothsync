import { Fragment } from "react";

export function Ladder({ levels, current, onSelect }: { levels: { id: string; label: string }[]; current: string; onSelect: (id: string) => void }) {
  return (
    <nav className="ladder" aria-label="Editing level">
      {levels.map((l, i) => (
        <Fragment key={l.id}>
          {i > 0 && (
            <span className="ladder-sep" aria-hidden="true">
              ›
            </span>
          )}
          <button type="button" className="ladder-pill" aria-current={l.id === current ? "true" : undefined} onClick={() => onSelect(l.id)}>
            {l.label}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
