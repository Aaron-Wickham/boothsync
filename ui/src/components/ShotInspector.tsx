import { memo, useId, useMemo, type ReactNode } from "react";
import type { Camera, EditRange, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { effectLabels } from "../lib/effects";
import { cutCount } from "../lib/ladder";
import { clockWords, placedBlocks, plural, whyCut } from "../lib/editPanel";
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
import { CutCameraTiles } from "./cuts/CutLevel";
import { AimSection } from "./cuts/AimSection";
import type { CutAiming } from "../lib/useCutAim";
import { ReasonButton } from "./cuts/controls";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Panel } from "../ui/Panel";
import { Row } from "../ui/Row";
import { Rows } from "../ui/Rows";
import { Section } from "../ui/Section";
import { Note } from "./Note";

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
  /** lets the cut go, and this panel with it */
  onClose?: () => void;
  /** Effects in preview is off: the effects line says so */
  fxOff?: boolean;
  /** the clip bank: Add as clip for a range of shots */
  clip?: ClipUi;
  /** where a 360 angle looks in this cut, and the shape of the video */
  aiming?: CutAiming;
  aspect?: number;
}

export const Chip = ({ project, id }: { project: Pick<Project, "cameras">; id: string | null }) => (
  <CamChip n={cameraNumber(project.cameras, id)} color={cameraColor(project.cameras, id)} reuse={cameraReuses(project.cameras, id)} />
);

const spans = (blocks: CoverageBlock[] | undefined): [number, number][] => placedBlocks(blocks).map((b) => [b.start, b.end]);

/** Share of the range by camera, in camera order: "[1] 38%". */
function rangeShares(shots: Shot[], cameras: Camera[]) {
  const total = shots.reduce((t, s) => t + (s.end - s.start), 0) || 1;
  return cameras
    .map((c) => ({ c, share: shots.filter((s) => s.camera_id === c.id).reduce((t, s) => t + (s.end - s.start), 0) / total }))
    .filter((x) => x.share > 0);
}

/** `.tl-side` for a selected shot or a range of shots (UX spec, ShotInspector). */
function ShotInspectorImpl({ shots, selection, project, blocks, beatPeriod, actions, onPlayFrom, onClose, fxOff, clip, aiming, aspect }: Props) {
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
    { label: "Re-cut", edit: true, disabled: allLocked, run: () => actions.rerollRange(range) },
    { label: "Play from 2 bars before", run: () => onPlayFrom(selection.start) },
  ];
  const frame = (title: string, children: ReactNode) => (
    <Panel className="tl-side edit-panel" title={title} label="Cut details" icon="cuts" actions={<PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Cut actions" />} onClose={onClose}>
      {children}
      {blocked && (
        <p id={bid} className="t-caption disabled-reason">
          {blocked}
        </p>
      )}
    </Panel>
  );

  if (selection.kind === "range") {
    const shares = rangeShares(picked, project.cameras);
    return frame(
      `${plural(cutCount(picked), "cut")} selected`,
      <>
        <div className="group">
          <p className="t-data">{fmtRange(selection.start, selection.end)}</p>
          <p className="t-label">{[beats !== null ? plural(beats, "beat") : null, `${locked} locked`].filter(Boolean).join(" · ")}</p>
        </div>
        {shares.length > 0 && (
          <Rows first="Cameras">
            <Section title="Cameras" value={shares.length}>
              {shares.map(({ c, share }) => (
                <Row key={c.id} label={c.label} lead={<Chip project={project} id={c.id} />}>
                  <span className="t-data">{Math.round(share * 100)}%</span>
                </Row>
              ))}
            </Section>
          </Rows>
        )}
        <div className="group">
          <div className="btn-row">
            <ReasonButton label="Lock all" reason={allLocked ? "Every cut here is already locked." : null} blockedId={bid} onClick={() => actions.lock(range)} />
            <ReasonButton label="Unlock all" reason={locked === 0 ? "No cuts here are locked." : null} blockedId={bid} onClick={() => actions.askUnlock(range)} />
          </div>
          <div className="btn-row">
            <ReasonButton icon="reroll" label="Re-cut selection" reason={allLocked ? ALL_LOCKED : null} blockedId={bid} onClick={() => actions.rerollRange(range)} />
          </div>
          {locked > 0 && !allLocked && <p className="t-caption">{`${plural(locked, "locked cut")} ${locked === 1 ? "stays" : "stay"}`}</p>}
          {clip && <ClipAction spec={rangeSpec(selection.start, selection.end)} ui={clip} />}
        </div>
      </>,
    );
  }

  const s = picked[0];
  const aim = aiming?.of(s, false);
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
  const why = whyCut(s.cut);
  const beatsN = beatPeriod ? Math.round(seconds / beatPeriod) : null;
  const recLine = camera && rec ? `Recording ${recordingLabel(rec, camera, project).name}${l.suffix ? ` · ${l.suffix}` : ""}` : null;
  const fact = [beatsN !== null ? plural(beatsN, "beat") : `${seconds.toFixed(2)} s`, why.charAt(0).toLowerCase() + why.slice(1)].join(" · ");
  // how lively the picture is here, in words (the 0–100 score stays out of sight)
  const full = [beatsN !== null ? plural(beatsN, "beat") : null, `${seconds.toFixed(2)} s`, `Why it cut: ${why}`, `Liveliness ${Math.round(s.alive * 100)}`, recLine].filter(Boolean).join(" · ");
  // who has no footage (the engine's notes: no_footage when nobody has picture, no_cut_point when another camera does)
  const othersHave = Object.entries(blocks).some(([id, b]) => id !== camera?.id && spans(b).some(([a, z]) => a < gapTo - 1e-6 && z > gapFrom + 1e-6));
  const noFootageWords = !camera
    ? null
    : s.locked
      ? `${l.label} has no footage here. The cut is locked to it.`
      : othersHave
        ? `No beat to cut on while ${l.label} hands over: ${clockWords(gapFrom)}–${clockWords(gapTo)} has no picture.`
        : null;
  return frame(
    "Cut",
    <>
      {/* one fact line (length and why it cut here); the seconds, the recording and how lively it is are its tooltip */}
      <div className="group">
        <p className="t-data">{fmtRange(s.start, s.end)}</p>
        <p title={full}>
          <span aria-hidden="true">{fact}</span>
          <span className="sr-only">{full}</span>
        </p>
        <Row label="Effects" aligned>
          <span data-testid="shot-effects">
            {fx.length ? fx.join(", ") : "None"}
            {fx.length > 0 && fxOff && <span className="muted">{" · off in preview"}</span>}
          </span>
        </Row>
      </div>
      {s.flags.length > 0 && (
        <ul className="reasons">
          {s.flags.includes("no_footage") && <Note as="li" level="warn">{noFootageWords ?? `No camera has footage from ${clockWords(gapFrom)} to ${clockWords(gapTo)}. The picture is blank there.`}</Note>}
          {s.flags.includes("held_unsure") && <Note as="li">Held through a stretch where the beat is unsure: there's no safe place to cut.</Note>}
          {s.flags.includes("held_frame") && <Note as="li">No camera has picture here. A still frame holds.</Note>}
          {s.flags.includes("held_ratio") && <Note as="li">Held longer to keep the camera mix on target.</Note>}
          {only && <Note as="li">{`${l.label || "This camera"} is set to 0% but is the only camera with footage here.`}</Note>}
        </ul>
      )}
      <Rows first="Camera">
        <Section title="Camera" value={l.label || "None"}>
          <CutCameraTiles project={project} shot={s} blocks={blocks} label="Camera for this shot" disabled={!!blocked} describedBy={bid} recLine={recLine} onPick={(id) => actions.setCamera(s, id)} />
          <span className="sr-only">Choosing a camera locks the cut.</span>
        </Section>
        {aiming && aim && <AimSection aiming={aiming} a={aim} project={project} aspect={aspect} disabled={!!blocked} describedBy={bid} refused={actions.opFail?.op === "set_aim" ? actions.opFail.reason : null} />}
      </Rows>
      <div className="btn-row">
        <Button aria-pressed={s.locked} disabled={!!blocked} aria-describedby={bid} onClick={() => actions.toggleLock(range)}>
          <Icon name={s.locked ? "unlock" : "lock"} />
          {s.locked ? "Unlock cut" : "Lock cut"}
        </Button>
        <ReasonButton icon="reroll" label="Try another" reason={s.locked ? "Unlock it to re-cut." : null} blockedId={bid} onClick={() => actions.rerollRange(range)} />
      </div>
    </>,
  );
}

export default memo(ShotInspectorImpl);
