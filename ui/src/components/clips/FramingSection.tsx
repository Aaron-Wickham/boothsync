/**
 * Framing, in the open clip's panel (spec §5.2 item 4, §5.3; mockups P6ClipFraming and P6ClipFollow): the
 * camera on screen "· for every clip", Fixed | Follow the DJ, and ◀ ▶ around a strip of the whole 16:9
 * picture with the window marked. At a cut, "This cut" with its own framing and "↺ Back to GOPRO 1's".
 * Follow before the camera's footage has been looked through offers the people job, and says the clip is
 * framed Fixed until then. Nothing here is amber.
 */
import { useId } from "react";
import type { Framing } from "../../api/types";
import type { FramingProblem, FramingTarget } from "../../lib/useVerticalMonitor";
import { Segmented, type RadioOption } from "../../ui/Segmented";
import CamChip from "../CamChip";
import type { CamChipInfo } from "../Lane";
import { Why } from "../EditControls";

const MODES: RadioOption<Framing["mode"]>[] = [
  { value: "fixed", label: "Fixed" },
  { value: "follow", label: "Follow the DJ" },
];

/**
 * How long finding people takes, from the footage it looks through: about 1 s per minute of footage (measured:
 * ~22 s for 33 min), rounded up to the next 10 s under a minute ("about 40 s"), else to the next minute ("about 2 min").
 */
export function findPeopleTime(footageS: number): string {
  const s = Math.max(1, Math.ceil(footageS / 60 - 1e-9));
  return s < 60 ? `about ${Math.ceil(s / 10) * 10} s` : `about ${Math.ceil(s / 60 - 1e-9)} min`;
}
export const findPeopleLabel = (camera: string, footageS: number) => `Find people in ${camera}'s footage · ${findPeopleTime(footageS)}`;
export const FALLBACK_NOTE = "Until then this clip is framed Fixed.";

interface Props {
  target: FramingTarget;
  chip: CamChipInfo | null;
  /** what a drag on the picture changes (the monitor's note) */
  note: string;
  /** why framing can't change now */
  blocked: string | null;
  onMode: (mode: Framing["mode"]) => void;
  onStep: (dir: -1 | 1) => void;
  onBack: () => void;
  onFindPeople: () => void;
  /** the last framing request failed */
  problem?: FramingProblem | null;
}

export function FramingSection({ target, chip, note, blocked, onMode, onStep, onBack, onFindPeople, problem = null }: Props) {
  const uid = useId();
  const blockedId = blocked ? `${uid}-blocked` : undefined;
  const label = target.cameraLabel;
  const off = !!blocked;

  let people: React.ReactNode = null;
  if (target.fallback) {
    people =
      target.people === "running" ? (
        <p className="muted help" role="status">{`Finding people in ${label}'s footage… ${FALLBACK_NOTE}`}</p>
      ) : (
        <div className="stack-tight">
          {target.people === "failed" && <p className="muted help">{`Couldn't find people in ${label}'s footage.`}</p>}
          <button type="button" className="btn" disabled={off} aria-describedby={blockedId} onClick={onFindPeople}>
            {target.people === "failed" ? "Try again" : findPeopleLabel(label, target.footageS)}
          </button>
          <p className="muted help" role={target.noProxy ? "status" : undefined}>
            {target.noProxy ?? FALLBACK_NOTE}
          </p>
        </div>
      );
  }

  return (
    <div className="stack-tight clip-section framing-section" role="group" aria-labelledby={`${uid}-title`}>
      <h3 className="side-sub" id={`${uid}-title`}>
        Framing
      </h3>
      <div className="row framing-camera">
        {chip && <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} />}
        <span>{label}</span>
        <span className="muted">· for every clip</span>
      </div>
      {target.cut && (
        <div className="row framing-cut">
          <span className="strong">This cut</span>
          {target.cut.own ? (
            <button type="button" className="btn ghost sm" disabled={off} aria-describedby={blockedId} onClick={onBack}>
              {`↺ Back to ${label}'s`}
            </button>
          ) : (
            <span className="muted">{`· ${label}'s until you change it`}</span>
          )}
        </div>
      )}
      {blocked && <Why id={blockedId!}>{blocked}</Why>}
      {problem && (
        <div className="notice error" role="alert">
          <div className="grow stack-tight">
            <p>{problem.text}</p>
            {problem.detail && (
              <details className="reason-why warn-more">
                <summary>Details</summary>
                <pre className="mono">{problem.detail}</pre>
              </details>
            )}
          </div>
          {problem.retry && (
            <button type="button" className="btn" disabled={off} aria-describedby={blockedId} onClick={problem.retry}>
              Try again
            </button>
          )}
        </div>
      )}
      <Segmented label={target.cut ? "This cut's framing mode" : "Framing mode"} options={MODES} value={target.framing.mode} onChange={onMode} disabled={off} describedBy={blockedId} />
      <div className="row framing-slider">
        <button type="button" className="btn sm" aria-label="Move the window left" disabled={off} aria-describedby={blockedId} onClick={() => onStep(-1)}>
          ◀
        </button>
        <div className="framing-strip" aria-hidden="true">
          <span className="framing-strip-window" data-testid="strip-window" style={{ left: `${target.strip.left * 100}%`, width: `${target.strip.width * 100}%` }} />
        </div>
        <button type="button" className="btn sm" aria-label="Move the window right" disabled={off} aria-describedby={blockedId} onClick={() => onStep(1)}>
          ▶
        </button>
      </div>
      {people}
      <p className="muted help">{note}</p>
    </div>
  );
}
