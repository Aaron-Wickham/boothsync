/**
 * Framing, in the open clip's panel (spec §5.2 item 4, §5.3): the camera on screen and Fixed | Follow the DJ. The
 * window itself is dragged on the picture (or moved with the arrow keys there). At a cut, "This cut" goes back to
 * its camera's framing. Follow before the camera's footage has been looked through offers the people job, and says
 * the clip is framed Fixed until then. Nothing here is accent.
 */
import { useId } from "react";
import type { Framing } from "../../api/types";
import type { FramingProblem, FramingTarget } from "../../lib/useVerticalMonitor";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Row } from "../../ui/Row";
import { Section, WarnValue } from "../../ui/Section";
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
export const findPeopleLabel = (camera: string, footageS: number) => `Find people in ${camera}'s footage, ${findPeopleTime(footageS)}`;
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
  /** picking the DJ in the picture is on */
  picking?: boolean;
  onPicking?: (on: boolean) => void;
  /** forget who was picked: the app decides again */
  onUnpick?: () => void;
  /** the last framing request failed */
  problem?: FramingProblem | null;
}

export function FramingSection({ target, chip, note, blocked, onMode, onBack, onFindPeople, picking = false, onPicking, onUnpick, problem = null }: Props) {
  const uid = useId();
  const blockedId = blocked ? `${uid}-blocked` : undefined;
  const label = target.cameraLabel;
  const off = !!blocked;

  let people: React.ReactNode = null;
  if (target.fallback) {
    people =
      target.people === "running" ? (
        <p className="t-caption" role="status">{`Finding people in ${label}'s footage… ${FALLBACK_NOTE}`}</p>
      ) : (
        <div className="group">
          {target.people === "failed" && <p className="t-caption">{`Couldn't find people in ${label}'s footage.`}</p>}
          <Button disabled={off} aria-describedby={blockedId} onClick={onFindPeople}>
            {target.people === "failed" ? "Try again" : findPeopleLabel(label, target.footageS)}
          </Button>
          <p className="t-caption" role={target.noProxy ? "status" : undefined}>
            {target.noProxy ?? FALLBACK_NOTE}
          </p>
        </div>
      );
  }

  return (
    <Section title="Framing" tip={note} className="framing-section" value={problem ? <WarnValue>Needs a look</WarnValue> : target.fallback ? "Fixed for now" : target.framing.mode === "follow" ? "Follow the DJ" : "Fixed"}>
      <Row label={label} lead={chip ? <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} /> : undefined}>
        {target.cut && !target.cut.own ? "This cut follows it" : undefined}
      </Row>
      {target.cut?.own && (
        <Row label="This cut">
          <Button size="sm" disabled={off} aria-describedby={blockedId} onClick={onBack}>
            <Icon name="reset" />
            {`Back to ${label}'s`}
          </Button>
        </Row>
      )}
      {blocked && <Why id={blockedId!}>{blocked}</Why>}
      {problem && (
        <div className="notice error" role="alert">
          <div className="grow group">
            <p>{problem.text}</p>
            {problem.detail && (
              <details className="reason-why warn-more">
                <summary>Details</summary>
                <pre className="mono">{problem.detail}</pre>
              </details>
            )}
          </div>
          {problem.retry && (
            <Button disabled={off} aria-describedby={blockedId} onClick={problem.retry}>
              Try again
            </Button>
          )}
        </div>
      )}
      <Segmented label={target.cut ? "This cut's framing mode" : "Framing mode"} options={MODES} value={target.framing.mode} onChange={onMode} disabled={off} describedBy={blockedId} />
      {people}
      {onPicking && target.framing.mode === "follow" && !target.fallback && (
        <div className="btn-row">
          <Button aria-pressed={picking} disabled={off || !target.canPick} aria-describedby={blockedId} onClick={() => onPicking(!picking)}>
            {picking ? "Cancel" : target.picked ? "Pick again" : "Wrong person? Pick the DJ"}
          </Button>
          {target.picked && !picking && (
            <Button variant="ghost" disabled={off} aria-describedby={blockedId} onClick={onUnpick}>
              <Icon name="reset" />
              Clear pick
            </Button>
          )}
        </div>
      )}
    </Section>
  );
}
