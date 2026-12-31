import { useContext, useState } from "react";
import { api } from "../api/client";
import type { Project, Recording, Shot } from "../api/types";
import { shotAt } from "../lib/edit";
import { AimContext } from "../lib/useFollows";
import { colourAt, colourName, LiveColourContext } from "../lib/liveColour";
import { stillKey } from "../lib/sphere";
import { shotLabel } from "../lib/shotLabel";
import CamChip from "./CamChip";
import { roleLabel } from "./Lane";
import RecSuffix from "./RecSuffix";

export const OUTSIDE_SLATE = "No cuts here. Your video starts at 0:00.";
/** after the last cut */
export const AFTER_SLATE = "No cuts here. Your video ends before this.";
/** the same, on a clip's own page */
export const OUTSIDE_CLIP_SLATE = "Outside your clip";
export const NO_FOOTAGE_SLATE = "No camera has footage here.";

/** What the program shows at one moment: the shot, the camera on air, or a slate in its place. */
export interface ProgramState {
  shot: Shot | null;
  /** the camera whose tile is visible; null when a slate covers the picture */
  cameraId: string | null;
  slate: string | null;
  /** a held frame (no camera has picture here): the still to show in place of the tiles */
  still?: { recId: string; t: number } | null;
  /** the shot's camera, for the caption (also over a slate the user chose) */
  caption: {
    number: number | null;
    color: string;
    reuse: boolean;
    label: string;
    role: string;
    suffix: string | null;
    locked: boolean;
  } | null;
}

/**
 * Which camera is on air at master time `t`. `active` is the recording under the playhead per
 * camera (null where the camera has no footage). A no_footage shot that still carries a camera
 * shows that camera wherever it covers the playhead and a slate over the rest.
 */
export function programState(shots: Shot[], project: Pick<Project, "cameras"> & Partial<Project>, active: Record<string, string | null>, t: number): ProgramState {
  const shot = shotAt(shots, t);
  if (!shot) return { shot: null, cameraId: null, slate: shots.length && t >= shots[shots.length - 1].end ? AFTER_SLATE : OUTSIDE_SLATE, caption: null };
  const l = shotLabel(shot, project);
  const caption = l.camera
    ? { number: l.number, color: l.color, reuse: l.reuse, label: l.label, role: roleLabel(l.camera.role), suffix: l.suffix, locked: shot.locked }
    : null;
  if (shot.hold != null && shot.recording_id) return { shot, cameraId: null, slate: null, still: { recId: shot.recording_id, t: shot.hold }, caption };
  if (!l.camera) return { shot, cameraId: null, slate: NO_FOOTAGE_SLATE, caption };
  const id = l.camera.id;
  if (active[id]) return { shot, cameraId: id, slate: null, caption };
  if (shot.flags.includes("no_footage") || shot.recording_id === null) {
    const slate = shot.locked ? `${l.camera.label} has no footage here. The cut is locked to it.` : NO_FOOTAGE_SLATE;
    return { shot, cameraId: null, slate, caption };
  }
  return { shot, cameraId: id, slate: null, caption }; // the tile's own slate explains it
}

/** A held frame's picture; the app says so when there is none (its drive is away, or nothing was filmed there). */
function HeldFrame({ src }: { src: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (broken !== src) return <img className="program-still" src={src} alt="Held frame" draggable={false} onError={() => setBroken(src)} />;
  return (
    <div className="slate">
      <span>No picture here</span>
    </div>
  );
}

/** Caption and program slates over the stacked tiles. The tiles themselves are in VideoGrid (they never unmount). */
export function ProgramOverlay({ state, effectsOff = false, projectId, still: held }: { state: ProgramState; effectsOff?: boolean; projectId?: string; /** the recording of the held frame */ still?: Recording | null }) {
  const c = state.caption;
  const colours = useContext(LiveColourContext);
  const aspect = useContext(AimContext)?.aspect;
  const still = state.still && projectId ? api.stillUrl(projectId, state.still.recId, state.still.t, stillKey(held, colourName(colourAt(colours[state.still.recId], state.shot ? (state.shot.start + state.shot.end) / 2 : 0)?.preview)), held?.media[0]?.sphere ? aspect : undefined) : null;
  return (
    <div className="program-overlay">
      {still && <HeldFrame src={still} />}
      {state.slate && (
        <div className="slate">
          <span>{state.slate}</span>
        </div>
      )}
      {c && (
        <div className="tile-cap">
          <div className="row">
            <CamChip n={c.number} color={c.color} reuse={c.reuse} />
            <span className="clamp tile-cap-name" title={`${c.label} · ${c.role}`}>{c.label}<span className="tile-cap-role">{` · ${c.role}`}</span></span>
            <RecSuffix suffix={c.suffix} />
            {c.locked && <span className="muted cap-locked">Locked</span>}
            {state.still && <span className="muted cap-locked">Held frame</span>}
            {effectsOff && <span className="fx-off">Motion off</span>}
          </div>
        </div>
      )}
    </div>
  );
}
