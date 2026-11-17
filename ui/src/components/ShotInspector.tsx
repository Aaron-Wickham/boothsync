import { memo, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Camera, EditRange, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { FX_NAME } from "../lib/effectsPanel";
import { effectsAt } from "../lib/effects";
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
const covers = (blocks: CoverageBlock[] | undefined, s: Pick<Shot, "start" | "end">) => uncovered(s.start, s.end, spans(blocks)).length === 0;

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

/** The camera menu: every camera, each with its chip; one without footage for the whole shot can still be chosen. */
function CameraMenu({ shot, project, blocks, actions, describedBy }: { shot: Shot; project: Project; blocks: Props["blocks"]; actions: EditActions; describedBy?: string }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const cur = shotLabel(shot, project);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setOpen(false);
        btn.current?.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const list = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus();
    };
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);
  return (
    <div className="menu-wrap camera-menu" ref={wrap}>
      <button ref={btn} type="button" className="btn" aria-haspopup="menu" aria-expanded={open} aria-label={`Camera, ${cur.camera ? cur.label : "none"}`} disabled={!!actions.blocked} aria-describedby={actions.blocked ? describedBy : undefined} onClick={() => setOpen((o) => !o)}>
        {cur.camera && <CamChip n={cur.number} color={cur.color} reuse={cur.reuse} />} <span className="clamp">{cur.camera ? cur.label : "No camera"}</span> ▾
      </button>
      {open && (
        <div className="menu" role="menu" aria-label="Camera">
          {project.cameras.map((c, i) => {
            const full = covers(blocks[c.id], shot);
            return (
              <button
                key={c.id}
                type="button"
                role="menuitem"
                className="btn ghost"
                autoFocus={c.id === shot.camera_id || (i === 0 && !shot.camera_id)}
                onClick={() => {
                  setOpen(false);
                  actions.setCamera(shot, c.id);
                }}
              >
                <CamChip n={i + 1} color={cameraColor(project.cameras, c.id)} reuse={cameraReuses(project.cameras, c.id)} /> {c.label}
                {!full && (
                  <>
                    {" "}
                    <span className="muted">· no footage for part of it</span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}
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
      <PanelMenu items={menu} readOnly={!!blocked} reason={blocked ?? ""} label="Shot actions" />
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
      <section className="tl-side panel" aria-label="Shot details">
        {head(plural(picked.length, "shot") + " selected")}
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
                  Every shot here is already locked.
                </p>
              )}
            </div>
            <div className="stack-tight">
              <button type="button" className="btn" disabled={!!blocked || locked === 0} aria-describedby={blocked ? bid : locked === 0 ? `${uid}-unlockall` : undefined} onClick={() => actions.askUnlock(range)}>
                Unlock all
              </button>
              {locked === 0 && !blocked && (
                <p id={`${uid}-unlockall`} className="muted disabled-reason">
                  No shots here are locked.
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
  const fx = effectsAt(s);
  const only = s.flags.includes("only_footage");
  // who has no footage (the engine's notes: no_footage when nobody has picture, no_cut_point when another camera does)
  const othersHave = Object.entries(blocks).some(([id, b]) => id !== camera?.id && spans(b).some(([a, z]) => a < gapTo - 1e-6 && z > gapFrom + 1e-6));
  const noFootageWords = !camera
    ? null
    : s.locked
      ? `${l.label} has no footage here. The shot is locked to it.`
      : othersHave
        ? `No beat to cut on while ${l.label} hands over: ${clockWords(gapFrom)}–${clockWords(gapTo)} has no picture.`
        : null;
  return (
    <section className="tl-side panel" aria-label="Shot details">
      {head(
        <>
          Shot · {l.camera && <CamChip n={l.number} color={l.color} reuse={l.reuse} />} {l.camera ? l.label : "No camera"}
        </>,
      )}
      <div className="panel-body stack">
        <div className="stack-tight">
          <p className="mono">{fmtRange(s.start, s.end)}</p>
          <p>{`${beatPeriod ? `${plural(Math.round(seconds / beatPeriod), "beat")} · ` : ""}${seconds.toFixed(2)} s`}</p>
          <p>{`Why it cut: ${whyCut(s.cut)}`}</p>
          <p data-testid="shot-effects">
            {`Effects: ${fx.length ? fx.map((k) => FX_NAME[k]).join(", ") : "None"}`}
            {fx.length > 0 && fxOff && <span className="muted">{" · off in preview"}</span>}
          </p>
          <p>{`Alive ${Math.round(s.alive * 100)}`}</p>
          {camera && rec && <p>{`Recording ${recordingLabel(rec, camera, project).name}${l.suffix ? ` · ${l.suffix}` : ""}`}</p>}
        </div>
        {s.flags.length > 0 && (
          <ul className="reasons">
            {s.flags.includes("no_footage") && <Reason level="warn">{noFootageWords ?? `No camera has footage from ${clockWords(gapFrom)} to ${clockWords(gapTo)}. The program shows a slate there.`}</Reason>}
            {s.flags.includes("held_unsure") && <Reason level="info">Held through a beat-unsure stretch: there's no safe place to cut.</Reason>}
            {s.flags.includes("held_ratio") && <Reason level="info">Held longer to keep the camera mix on target.</Reason>}
            {only && <Reason level="info">{`${l.label || "This camera"} is set to 0% but is the only camera with footage here.`}</Reason>}
          </ul>
        )}
        <div className="stack-tight">
          <CameraMenu shot={s} project={project} blocks={blocks} actions={actions} describedBy={bid} />
          <p className="muted">Choosing a camera locks the shot.</p>
        </div>
        <div className="row wrap">
          <button type="button" className="btn" aria-pressed={s.locked} disabled={!!blocked} aria-describedby={bid} onClick={() => actions.toggleLock(range)}>
            {s.locked ? "Unlock shot" : "Lock shot"}
          </button>
          <ReasonButton label="Re-roll shot" reason={blocked ? null : s.locked ? "Unlock it to re-roll." : null} describedBy={bid} disabled={!!blocked} onClick={() => actions.rerollRange(range)} />
        </div>
        {note}
      </div>
    </section>
  );
}

export default memo(ShotInspectorImpl);
