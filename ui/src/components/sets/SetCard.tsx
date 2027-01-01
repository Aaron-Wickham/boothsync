import { useCallback, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import type { EventSetView } from "../../api/types";
import { cameraOn, edgeFits, filmedS, filmedText, locked, longShare, unnamed, type Edge } from "../../lib/eventSets";
import { lengthWords } from "../../lib/lengthWords";
import { usePlayheadSelect, type PlayheadStore } from "../../lib/playhead";
import { formatClock } from "../../lib/timecode";
import type { LaneInfo } from "../../lib/timeline";
import { Button } from "../../ui/Button";
import { Progress } from "../../ui/Progress";
import CamChip from "../CamChip";
import type { CamChipInfo } from "../Lane";
import { NameField } from "../NameField";

const EDGE_WORD = { start: "Starts", end: "Ends" } as const;

interface EdgeRowProps {
  set: EventSetView;
  edge: Edge;
  playhead: PlayheadStore;
  onEdge: (edge: Edge, t: number) => void;
}

function EdgeRow({ set, edge, playhead, onEdge }: EdgeRowProps) {
  const fits = usePlayheadSelect(playhead, useCallback((t: number) => edgeFits(set, edge, t), [set, edge]));
  return (
    <>
      <span className="muted">{EDGE_WORD[edge]}</span>
      <span className="mono">{formatClock(set[edge])}</span>
      {!locked(set) && (
        <Button size="sm" disabled={!fits} aria-label={`${EDGE_WORD[edge]}: set at playhead`} title={fits ? undefined : "A set is at least 10 seconds long."} onClick={() => onEdge(edge, playhead.get())}>
          Set at playhead
        </Button>
      )}
    </>
  );
}

interface Props {
  n: number;
  set: EventSetView;
  /** every set of the night */
  sets: EventSetView[];
  lanes: LaneInfo[];
  chips: Record<string, CamChipInfo>;
  open: boolean;
  playhead: PlayheadStore;
  /** how far its project has got, 0 to 1 */
  progress: number | null;
  /** why it couldn't be made, in plain words */
  why: string | null;
  /** it waits for an answer from the engine */
  busy: boolean;
  onOpen: () => void;
  onName: (name: string) => void;
  onEdge: (edge: Edge, t: number) => void;
  onCamera: (id: string, on: boolean) => void;
  onDelete: () => void;
  onRetry: () => void;
  onPutBack: () => void;
  onMakeAgain: () => void;
}

/** One set in the panel: its facts while closed; open, its name, edges and cameras. One that has its project only opens it. */
export default function SetCard({ n, set, sets, lanes, chips, open, playhead, progress, why, busy, onOpen, onName, onEdge, onCamera, onDelete, onRetry, onPutBack, onMakeAgain }: Props) {
  const el = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) el.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  // the button that opened it is gone: the keyboard goes on from the card
  const pressed = useRef(false);
  useEffect(() => {
    if (open && pressed.current) el.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [open]);
  const mine = locked(set);
  const over = mine ? null : longShare(set, sets);
  const cams = lanes.filter((l) => cameraOn(l, set));
  const state =
    set.state === "making" ? (
      <div className="stack-tight">
        <span className="muted t-label">{progress ? "Making the project" : "Waiting"}</span>
        <Progress label={`Making ${set.name}`} value={progress ?? 0} />
      </div>
    ) : set.state === "made" ? (
      <Link className="btn sm set-open" to={`/p/${set.project_id}`} aria-label={`Open ${set.name}`}>
        Open
      </Link>
    ) : set.state === "removed" ? (
      <div className="stack-tight">
        <span className="muted t-label">Its project was taken off your list</span>
        <div className="row">
          <Button size="sm" disabled={busy} onClick={onPutBack}>
            Put back
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} title="Makes a fresh project. The old one's folder stays." onClick={onMakeAgain}>
            Make again
          </Button>
        </div>
      </div>
    ) : set.state === "failed" ? (
      <div className="stack-tight" role="alert">
        <span className="field-error">{why}</span>
        <Button size="sm" disabled={busy} onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : null;

  const facts = (
    <>
      <span className="set-card-top">
        <b>
          {unnamed(set.name) ? set.name : `${n}. ${set.name}`}
        </b>
        <span className="muted t-label">{lengthWords(set.end - set.start)}</span>
      </span>
      <span className="muted t-label">{cams.length === 1 ? "1 camera" : `${cams.length} cameras`}</span>
    </>
  );
  return (
    <li ref={el} tabIndex={-1} aria-label={set.name} className="set-card" data-open={open || undefined} data-set={set.id}>
      {!open ? (
        <button type="button" className="set-card-pick" aria-expanded={false} onClick={() => ((pressed.current = true), onOpen())}>
          {facts}
        </button>
      ) : mine ? (
        <div className="set-card-pick">{facts}</div>
      ) : (
        <NameField key={set.id} name={set.name} placeholder={`Set ${n}`} ariaLabel="Set name" onSave={onName} />
      )}
      {open && (
        <div className="set-ends" data-locked={mine || undefined}>
          <EdgeRow set={set} edge="start" playhead={playhead} onEdge={onEdge} />
          <EdgeRow set={set} edge="end" playhead={playhead} onEdge={onEdge} />
        </div>
      )}
      {over && (
        <div className="stack-tight set-over">
          <span className="t-label">Shares {lengthWords(over.s)} with the next set</span>
          <Button size="sm" className="set-open" disabled={busy} onClick={() => onEdge("end", over.next.start)}>
            End it where the next starts
          </Button>
        </div>
      )}
      {open && !mine && (
        <div role="group" aria-label="Cameras">
          {lanes.map((l) => {
            const on = cameraOn(l, set);
            const note = filmedText(l, set);
            return (
              <button key={l.camera.id} type="button" role="switch" aria-checked={on} className="switch set-camera" disabled={filmedS(l, set) <= 0} onClick={() => onCamera(l.camera.id, !on)}>
                <CamChip {...chips[l.camera.id]} />
                <span className="set-camera-name">
                  {l.camera.label}
                  {note && <small className="muted">{note}</small>}
                </span>
                <span className="switch-track" aria-hidden="true">
                  <span className="switch-knob" />
                </span>
              </button>
            );
          })}
        </div>
      )}
      {state}
      {open && !mine && (
        <Button size="sm" variant="ghost" className="set-delete" onClick={onDelete}>
          Delete set
        </Button>
      )}
    </li>
  );
}
