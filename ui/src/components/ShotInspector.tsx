import { memo, useId, useMemo, type ReactNode } from "react";
import type { Camera, EditRange, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { effectLabels } from "../lib/effects";
import { clockWords, footageIn, placedBlocks, plural, whyCut } from "../lib/editPanel";
import { selectedShots, type EditSelection } from "../lib/editSelection";
import { recordingLabel } from "../lib/recordingLabel";
import { shotLabel } from "../lib/shotLabel";
import { fmtRange } from "../lib/songMap";
import type { CoverageBlock } from "../lib/timeline";
import { ALL_LOCKED, type EditActions } from "../lib/useEditActions";
import CamChip from "./CamChip";
import { ClipAction } from "./ClipAction";
import { rangeSpec } from "../lib/clipBank";
import type { ClipUi } from "../lib/useClipBank";
import { uncovered } from "./EditLane";
import { PanelMenu, type MenuItem } from "./SongMapActions";
import { Segmented, type RadioOption } from "../ui/Segmented";

interface Props {
  shots: Shot[];
  selection: EditSelection;
  project: Project;
  /** camera id -> coverage blocks (which cameras have footage for a whole shot) */
  blocks: Record<string, CoverageBlock[]>;
  /** seconds per beat, null when unknown */
  beatPeriod: number | null;
  actions: EditActions;
  onPlayFrom: (t: number) => void;
  /** Effects in preview is off: the effects line says so */
  fxOff?: boolean;
  /** the clip bank: Add as clip for a range of shots */
  clip?: ClipUi;
}

export const Chip = ({ project, id }: { project: Pick<Project, "cameras">; id: string | null }) => (
  <CamChip n={cameraNumber(project.cameras, id)} color={cameraColor(project.cameras, id)} reuse={cameraReuses(project.cameras, id)} />
);

const Reason = ({ level, children }: { level: "warn" | "info"; children: ReactNode }) => (
  <li className={`reason${level === "info" ? " info" : ""}`}>
    <span className={`wi ${level}`} aria-hidden="true">
      {level === "info" ? "ⓘ" : "▲"}
    </span>
    {level === "info" && <span className="sr-only">Note: </span>}
    <span>{children}</span>
  </li>
);

const spans = (blocks: CoverageBlock[] | undefined): [number, number][] => placedBlocks(blocks).map((b) => [b.start, b.end]);

/** Re-roll with its reason as text beside it (never only a tooltip). */
function ReasonButton({ label, reason, disabled, describedBy, onClick }: { label: string; reason: string | null; disabled?: boolean; describedBy?: string; onClick: () => void }) {
  const id = useId();
  return (
    <div className="stack-tight">
      <button type="button" className="btn" disabled={disabled || !!reason} aria-describedby={reason ? id : disabled ? describedBy : undefined} onClick={onClick}>
        {label}
      </button>
      {reason && (
        <p id={id} className="muted disabled-reason">
          {reason}
        </p>
      )}
    </div>
  );
}

/** The shot's camera: every camera side by side, each with its chip. One with footage for part of the shot
 * can be chosen (another camera fills the rest); one with none in it can't (it would never be on screen). */
function CameraMenu({ shot, project, blocks, actions, describedBy }: { shot: Shot; project: Project; blocks: Props["blocks"]; actions: EditActions; describedBy?: string }) {
  const options: RadioOption<string>[] = project.cameras.map((c, i) => ({
    value: c.id,
    label: c.label,
    title: { all: undefined, part: "No footage for part of it", none: "No footage in this cut" }[footageIn(blocks[c.id], shot)],
    disabled: c.id !== shot.camera_id && footageIn(blocks[c.id], shot) === "none",
    icon: <CamChip n={i + 1} color={cameraColor(project.cameras, c.id)} reuse={cameraReuses(project.cameras, c.id)} />,
  }));
  return (
    <div className={options.length > 5 ? "seg-wrap" : undefined}>
      <Segmented
        label="Camera for this shot"
        size="sm"
        options={options}
        value={shot.camera_id}
        onChange={(id) => {
          if (id) actions.setCamera(shot, id); // the current camera too: choosing locks the cut
        }}
        disabled={!!actions.blocked}
        describedBy={actions.blocked ? describedBy : undefined}
      />
    </div>
  );
}

/** Share of the range by camera, in camera order: "[1] 38%". */
function rangeShares(shots: Shot[], cameras: Camera[]) {
  const total = shots.reduce((t, s) => t + (s.end - s.start), 0) || 1;
  return cameras
    .map((c) => ({ c, share: shots.filter((s) => s.camera_id === c.id).reduce((t, s) => t + (s.end - s.start), 0) / total }))
    .filter((x) => x.share > 0);
}

/** `.tl-side` for a selected shot or a range of shots (UX spec, ShotInspector). */
function ShotInspectorImpl({ shots, selection, project, blocks, beatPeriod, actions, onPlayFrom, fxOff, clip }: Props) {
  const uid = useId();
  const bid = actions.blocked ? `${uid}-blocked` : undefined;
  const picked = useMemo(() => selectedShots(shots, selection), [shots, selection]);
  const range: EditRange = { start: selection.start, end: selection.end };
  const blocked = actions.blocked;
  if (!picked.length) return null;
  const locked = picked.filter((s) => s.locked).length;
  const allLocked = locked === picked.length;
  const beats = beatPeriod ? Math.round((selection.end - selection.start) / beatPeriod) : null;

  const menu: MenuItem[] = [
    { label: allLocked ? "Unlock" : "Lock", edit: true, run: () => actions.toggleLock(range) },
    { label: "Re-roll", edit: true, disabled: allLocked, run: () => actions.rerollRange(range) },
    { label: "Play from 2 bars before", run: () => onPlayFrom(selection.start) },
  ];
  const head = (title: ReactNode) => (
    <div className="panel-head">
      <h2 className="grow side-title">{title}</h2>
      <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Cut actions" />
    </div>
  );
  const note = blocked && (
    <p id={bid} className="muted disabled-reason">
      {blocked}
    </p>
  );

  if (selection.kind === "range") {
    const shares = rangeShares(picked, project.cameras);
    return (
      <section className="tl-side panel" aria-label="Cut details">
        {head(plural(picked.length, "cut") + " selected")}
        <div className="panel-body stack">
          <div className="stack-tight">
            <p className="mono">{fmtRange(selection.start, selection.end)}</p>
            <p>
              {beats !== null ? `${plural(beats, "beat")} · ` : ""}
              {`${locked} locked`}
            </p>
            {shares.length > 0 && (
              <p className="row shares">
                {shares.map(({ c, share }) => (
                  <span key={c.id} className="share">
                    <Chip project={project} id={c.id} /> {Math.round(share * 100)}%
                  </span>
                ))}
              </p>
            )}
          </div>
          <div className="row wrap">
            <div className="stack-tight">
              <button type="button" className="btn" disabled={!!blocked || allLocked} aria-describedby={blocked ? bid : allLocked ? `${uid}-lockall` : undefined} onClick={() => actions.lock(range)}>
                Lock all
              </button>
              {allLocked && !blocked && (
                <p id={`${uid}-lockall`} className="muted disabled-reason">
                  Every cut here is already locked.
                </p>
              )}
            </div>
            <div className="stack-tight">
              <button type="button" className="btn" disabled={!!blocked || locked === 0} aria-describedby={blocked ? bid : locked === 0 ? `${uid}-unlockall` : undefined} onClick={() => actions.askUnlock(range)}>
                Unlock all
              </button>
              {locked === 0 && !blocked && (
                <p id={`${uid}-unlockall`} className="muted disabled-reason">
                  No cuts here are locked.
                </p>
              )}
            </div>
          </div>
          <div className="row wrap">
            <ReasonButton label="Re-roll selection" reason={blocked ? null : allLocked ? ALL_LOCKED : null} describedBy={bid} disabled={!!blocked} onClick={() => actions.rerollRange(range)} />
            {locked > 0 && !allLocked && <span className="muted">{`(${locked} ${locked === 1 ? "stays" : "stay"})`}</span>}
          </div>
          {clip && <ClipAction spec={rangeSpec(selection.start, selection.end)} ui={clip} />}
          {note}
        </div>
      </section>
    );
  }

  const s = picked[0];
  const l = shotLabel(s, project);
  const camera = l.camera;
  const rec = camera?.recordings.find((r) => r.id === s.recording_id);
  // the stretches without picture: against the shot's own recording when it has one, else any of the camera's
  const gaps = s.flags.includes("no_footage") ? (camera ? uncovered(s.start, s.end, spans((blocks[camera.id] ?? []).filter((b) => s.recording_id === null || b.recId === s.recording_id))) : [[s.start, s.end] as [number, number]]) : [];
  const gapFrom = gaps.length ? gaps[0][0] : s.start;
  const gapTo = gaps.length ? gaps[gaps.length - 1][1] : s.end;
  const seconds = s.end - s.start;
  const fx = effectLabels(s);
  const only = s.flags.includes("only_footage");
  // who has no footage (the engine's notes: no_footage when nobody has picture, no_cut_point when another camera does)
  const othersHave = Object.entries(blocks).some(([id, b]) => id !== camera?.id && spans(b).some(([a, z]) => a < gapTo - 1e-6 && z > gapFrom + 1e-6));
  const noFootageWords = !camera
    ? null
    : s.locked
      ? `${l.label} has no footage here. The cut is locked to it.`
      : othersHave
        ? `No beat to cut on while ${l.label} hands over: ${clockWords(gapFrom)}–${clockWords(gapTo)} has no picture.`
        : null;
  return (
    <section className="tl-side panel" aria-label="Cut details">
      {head(
        <>
          Cut · {l.camera && <CamChip n={l.number} color={l.color} reuse={l.reuse} />} {l.camera ? l.label : "No camera"}
        </>,
      )}
      <div className="panel-body stack">
        <div className="stack-tight">
          <p className="mono">{fmtRange(s.start, s.end)}</p>
          <p>{`${beatPeriod ? `${plural(Math.round(seconds / beatPeriod), "beat")} · ` : ""}${seconds.toFixed(2)} s`}</p>
          <p>{`Why it cut: ${whyCut(s.cut)}`}</p>
          <p data-testid="shot-effects">
            {`Effects: ${fx.length ? fx.join(", ") : "None"}`}
            {fx.length > 0 && fxOff && <span className="muted">{" · off in preview"}</span>}
          </p>
          <p>{`Liveliness ${Math.round(s.alive * 100)}`}</p>
          {camera && rec && <p>{`Recording ${recordingLabel(rec, camera, project).name}${l.suffix ? ` · ${l.suffix}` : ""}`}</p>}
        </div>
        {s.flags.length > 0 && (
          <ul className="reasons">
            {s.flags.includes("no_footage") && <Reason level="warn">{noFootageWords ?? `No camera has footage from ${clockWords(gapFrom)} to ${clockWords(gapTo)}. The program shows a slate there.`}</Reason>}
            {s.flags.includes("held_unsure") && <Reason level="info">Held through a beat-unsure stretch: there's no safe place to cut.</Reason>}
          {s.flags.includes("held_frame") && <Reason level="info">No camera has picture here. A still frame holds.</Reason>}
            {s.flags.includes("held_ratio") && <Reason level="info">Held longer to keep the camera mix on target.</Reason>}
            {only && <Reason level="info">{`${l.label || "This camera"} is set to 0% but is the only camera with footage here.`}</Reason>}
          </ul>
        )}
        <div className="stack-tight">
          <CameraMenu shot={s} project={project} blocks={blocks} actions={actions} describedBy={bid} />
          <p className="muted">Choosing a camera locks the cut.</p>
        </div>
        <div className="row wrap">
          <button type="button" className="btn" aria-pressed={s.locked} disabled={!!blocked} aria-describedby={bid} onClick={() => actions.toggleLock(range)}>
            {s.locked ? "Unlock cut" : "Lock cut"}
          </button>
          <ReasonButton label="Re-roll cut" reason={blocked ? null : s.locked ? "Unlock it to re-roll." : null} describedBy={bid} disabled={!!blocked} onClick={() => actions.rerollRange(range)} />
        </div>
        {note}
      </div>
    </section>
  );
}

export default memo(ShotInspectorImpl);
