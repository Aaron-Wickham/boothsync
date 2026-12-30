/**
 * Things to check, in three places that say the same: the count in the app bar, a row of flags on the timeline, and the
 * list in the side panel, where each line has the buttons that settle it (lib/checks.ts finds them).
 */
import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeFlags, type Check } from "../lib/checks";
import { fmtShort } from "../lib/songMap";
import { timeToX, type View } from "../lib/timeline";
import type { ChecksApi } from "../lib/useChecks";
import { NextStepSlot } from "../shell/NextStep";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Icon, type IconName } from "../ui/Icon";
import { Disclosure, Panel } from "../ui/Panel";
import { TrackHead } from "./TrackHead";

const ICONS: Record<Check["kind"], IconName> = { drop: "drops", song: "songMap", colour: "colour", cut: "cuts", sync: "camera", zoom: "motion" };

/** The count, left of Next. Gone when nothing is left. */
export function ChecksButton({ n, open, onClick }: { n: number; open: boolean; onClick: () => void }) {
  const slot = useContext(NextStepSlot);
  if (slot === null || n === 0) return null;
  const el = (
    <button type="button" className="checks-pill" aria-expanded={open} aria-label={`${n} to check`} title={`${n} to check (⇧N)`} onClick={onClick}>
      <Icon name="marker" />
      {n}
      <span className="checks-pill-word">to check</span>
    </button>
  );
  return slot ? createPortal(el, slot) : el;
}

export function CheckLaneHead({ n }: { n: number }) {
  return (
    <TrackHead icon="marker" name="To check" className="check-head">
      <span className="t-data">{n}</span>
    </TrackHead>
  );
}

interface LaneProps {
  items: Check[];
  picked: string | null;
  view: View;
  widthPx: number;
  onPick: (c: Check) => void;
}

/** A flag where each line is; flags too near each other are one with a number, and a press goes through them in turn. */
export const CheckLane = memo(function CheckLane({ items, picked, view, widthPx, onPick }: LaneProps) {
  const flags = useMemo(() => placeFlags(items, view, widthPx), [items, view, widthPx]);
  return (
    <div className="check-lane" role="group" aria-label="To check">
      {items.map((c) => {
        if (c.end === undefined || c.end < view.start || c.t > view.end) return null;
        const x = timeToX(c.t, view, widthPx);
        return <span key={c.key} className="check-span" style={{ left: `${x}px`, width: `${timeToX(c.end, view, widthPx) - x}px` }} />;
      })}
      {flags.map(({ x, items: here }) => {
        const at = here.findIndex((c) => c.key === picked);
        const say = here.map((c) => `${c.text}, ${fmtShort(c.t)}`).join("\n");
        return (
          <button key={here[0].key} type="button" className="check-flag" aria-pressed={at >= 0} aria-label={say} title={say} style={{ left: `${x}px` }} onPointerDown={(e) => e.stopPropagation()} onClick={() => onPick(here[(at + 1) % here.length])}>
            {here.length > 1 ? here.length : <Icon name={ICONS[here[0].kind]} size={14} />}
          </button>
        );
      })}
    </div>
  );
});

export interface CheckAct {
  label: string;
  run: () => void;
  /** it leaves the list for another place: nothing is settled yet */
  leaves?: boolean;
  /** why it can't be done now */
  off?: string | null;
}

function Line({ c, picked, done, onPick, children }: { c: Check; picked: boolean; done?: boolean; onPick: () => void; children: React.ReactNode }) {
  const li = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (picked) li.current?.scrollIntoView?.({ block: "nearest" });
  }, [picked]);
  return (
    <li ref={li} className={done ? "check-item done" : "check-item"} data-picked={picked || undefined}>
      <button type="button" className="check-line" aria-expanded={picked} onClick={onPick}>
        <Icon name={done ? "check" : ICONS[c.kind]} />
        <span>{c.text}</span>
        <span className="check-time">{fmtShort(c.t)}</span>
      </button>
      {picked && <div className="check-acts">{children}</div>}
    </li>
  );
}

/** The list. `off`: nothing can be saved now, and why. */
export function ChecksPanel({ checks, acts, off, onClose }: { checks: ChecksApi; acts: (c: Check) => CheckAct[]; off: string | null; onClose: () => void }) {
  const { open, checked, picked, pick, answered, fine, putBack } = checks;
  const [doneOpen, setDoneOpen] = useState(false);
  return (
    <Panel title="To check" icon="marker" className="checks-panel" onClose={onClose}>
      {open.length > 0 ? (
        <ul className="check-list" aria-label="To check">
          {open.map((c) => (
            <Line key={c.key} c={c} picked={c.key === picked} onPick={() => pick(c)}>
              {acts(c).map((a) => (
                <Button
                  key={a.label}
                  size="sm"
                  disabled={!!(off ?? a.off)}
                  title={off ?? a.off ?? undefined}
                  onClick={() => {
                    a.run();
                    if (!a.leaves) answered(c);
                  }}
                >
                  {a.label}
                </Button>
              ))}
              {c.kind !== "drop" && (
                <Button size="sm" variant="ghost" disabled={!!off} title={off ?? undefined} onClick={() => fine(c)}>
                  It's fine
                </Button>
              )}
            </Line>
          ))}
        </ul>
      ) : (
        <EmptyState title="Nothing to check">{checked.length ? `You went through all ${checked.length}.` : "New ones show up here."}</EmptyState>
      )}
      {checked.length > 0 && (
        <div className="checks-done">
          <Disclosure title="Checked" summary={String(checked.length)} open={doneOpen} onOpenChange={setDoneOpen}>
            <ul className="check-list" aria-label="Checked">
              {checked.map((c) => (
                <Line key={c.key} c={c} done picked={c.key === picked} onPick={() => pick(c)}>
                  <Button size="sm" disabled={!!off} title={off ?? undefined} onClick={() => putBack(c)}>
                    Put it back
                  </Button>
                </Line>
              ))}
            </ul>
          </Disclosure>
        </div>
      )}
    </Panel>
  );
}
