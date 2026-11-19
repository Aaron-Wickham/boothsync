/** One cut (spec §5.2): length, camera, split, merge, lock, re-roll. Every hand change locks the cut. */
import { useId, type ReactNode } from "react";
import type { Grid, Shot } from "../../api/types";
import { gridBeats } from "../../lib/cutsEdit";
import { cameraColor, cameraReuses } from "../../lib/edit";
import { effectLabels } from "../../lib/effects";
import { clockWords, placedBlocks, plural } from "../../lib/editPanel";
import { cutLabel, whyText } from "../../lib/ladder";
import { recordingLabel } from "../../lib/recordingLabel";
import { shotLabel } from "../../lib/shotLabel";
import { fmtRange } from "../../lib/songMap";
import type { CoverageBlock } from "../../lib/timeline";
import CamChip from "../CamChip";
import { uncovered } from "../EditLane";
import { roleLabel } from "../Lane";
import { Segmented } from "../../ui/Segmented";
import { ReasonButton, Refused } from "./controls";
import type { LevelCtx } from "./levels";

/** The cut length presets (beats); a length in use that isn't one shows as a choice of its own. */
const CUT_LENGTHS = [1, 2, 4, 8, 16];

const spans = (blocks: CoverageBlock[] | undefined): [number, number][] => placedBlocks(blocks).map((b) => [b.start, b.end]);
const covers = (blocks: CoverageBlock[] | undefined, s: Pick<Shot, "start" | "end">) => uncovered(s.start, s.end, spans(blocks)).length === 0;

const Reason = ({ level, children }: { level: "warn" | "info"; children: ReactNode }) => (
  <li className={`reason${level === "info" ? " info" : ""}`}>
    <span className={`wi ${level}`} aria-hidden="true">
      {level === "info" ? "ⓘ" : "▲"}
    </span>
    {level === "info" && <span className="sr-only">Note: </span>}
    <span>{children}</span>
  </li>
);

export interface CutProps {
  c: LevelCtx;
  shot: Shot;
  /** camera id -> coverage blocks */
  blocks: Record<string, CoverageBlock[]>;
  /** the beat grid (null: no analysis, no length controls) */
  grid: Grid | null;
  /** the playhead is inside this cut (Split at playhead) and where it is */
  playheadIn: boolean;
  now: () => number;
  /** Effects in preview is off */
  fxOff?: boolean;
}

/** Why this cut has no picture, in words (the engine's notes: no_footage when nobody has picture, no_cut_point when another camera does). */
function noFootageWords(s: Shot, c: LevelCtx, blocks: CutProps["blocks"]): string {
  const l = shotLabel(s, c.project);
  const camera = l.camera;
  const gaps = camera ? uncovered(s.start, s.end, spans((blocks[camera.id] ?? []).filter((b) => s.recording_id === null || b.recId === s.recording_id))) : [[s.start, s.end] as [number, number]];
  const from = gaps.length ? gaps[0][0] : s.start;
  const to = gaps.length ? gaps[gaps.length - 1][1] : s.end;
  const othersHave = Object.entries(blocks).some(([id, b]) => id !== camera?.id && spans(b).some(([a, z]) => a < to - 1e-6 && z > from + 1e-6));
  if (camera && s.locked) return `${l.label} has no footage here. The cut is locked to it.`;
  if (camera && othersHave) return `No beat to cut on while ${l.label} hands over: ${clockWords(from)}–${clockWords(to)} has no picture.`;
  return `No camera has footage from ${clockWords(from)} to ${clockWords(to)}. The program shows a slate there.`;
}

export function CutLevel({ c, shot: s, blocks, grid, playheadIn, now, fxOff }: CutProps) {
  const uid = useId();
  const { actions: a, blockedId, project } = c;
  const shots = c.shots;
  const i = shots.indexOf(s);
  const last = i === shots.length - 1;
  const beats = grid && grid.beats.length ? gridBeats(grid, s.start, s.end) : null;
  const range = { start: s.start, end: s.end };
  const l = shotLabel(s, project);
  const rec = l.camera?.recordings.find((r) => r.id === s.recording_id);
  const fx = effectLabels(s);
  const fail = a.opFail;
  // changed by hand (length, split, merge, a moved edge, a camera), not just locked: an edge it placed, or one done this session
  const byHand = a.handCuts.some((t) => Math.abs(t - s.start) < 1e-6) || s.cut === "hand" || shots[i + 1]?.cut === "hand";
  return (
    <div className="stack cuts-level cut-level">
      <div className="stack-tight">
        <h3 className="cuts-title">{cutLabel(s, c.view.edit!)}</h3>
        <p className="mono">{fmtRange(s.start, s.end)}</p>
        <p className="muted help">{`${beats ? `${plural(beats, "beat")} · ` : ""}${(s.end - s.start).toFixed(2)} s · Liveliness ${Math.round(s.alive * 100)}`}</p>
        <p>{`Why here: ${whyText(s, c.data)}`}</p>
      </div>
      {s.flags.length > 0 && (
        <ul className="reasons">
          {s.flags.includes("no_footage") && <Reason level="warn">{noFootageWords(s, c, blocks)}</Reason>}
          {s.flags.includes("held_unsure") && <Reason level="info">Held through a beat-unsure stretch: there's no safe place to cut.</Reason>}
          {s.flags.includes("held_ratio") && <Reason level="info">Held longer to keep the camera mix on target.</Reason>}
          {s.flags.includes("only_footage") && <Reason level="info">{`${l.label || "This camera"} is set to 0% but is the only camera with footage here.`}</Reason>}
        </ul>
      )}

      {beats !== null && (
        <div className="stack-tight">
          <h3 className="side-sub" title="Changing the length locks the cut. You can also drag its edges on the timeline; they snap to the beat.">
            Length
          </h3>
          <div className="row cut-length-pick">
            <Segmented
              label="Cut length in beats"
              size="sm"
              options={[...new Set([...CUT_LENGTHS, beats])].sort((x, y) => x - y).map((n) => ({ value: n, label: String(n), title: plural(n, "beat") }))}
              value={beats}
              onChange={(n) => {
                if (n !== beats) a.setLength(s, n);
              }}
              disabled={!!blockedId}
              describedBy={blockedId}
            />
            <span className="muted help">beats</span>
          </div>
          <Refused reason={fail && (fail.op === "set_length" || fail.op === "move_edge") ? fail.reason : null} />
        </div>
      )}

      <div className="stack-tight">
        <h3 className="side-sub" id={`${uid}-cam`}>
          Camera
        </h3>
        <div className="cam-tiles" role="group" aria-labelledby={`${uid}-cam`}>
          {project.cameras.map((cam, n) => {
            const partial = !covers(blocks[cam.id], s);
            return (
              <button
                key={cam.id}
                type="button"
                className="cam-tile"
                aria-pressed={cam.id === s.camera_id}
                aria-label={`${cam.label} ${roleLabel(cam.role)}${partial ? " · no footage for part of it" : ""}`}
                disabled={!!blockedId}
                aria-describedby={blockedId}
                onClick={() => cam.id !== s.camera_id && a.setCamera(s, cam.id)}
              >
                <span className="row cam-tile-head">
                  <CamChip n={n + 1} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />
                  <span className="clamp">{cam.label}</span>
                </span>
                <span className="muted cam-tile-role">{partial ? `${roleLabel(cam.role)} · no footage for part of it` : roleLabel(cam.role)}</span>
              </button>
            );
          })}
        </div>
        <p className="muted help">Choosing a camera locks the cut.</p>
        {l.camera && rec && <p className="muted help">{`Recording ${recordingLabel(rec, l.camera, project).name}${l.suffix ? ` · ${l.suffix}` : ""}`}</p>}
      </div>

      <div className="stack-tight">
        <div className="row wrap" data-tour="reroll">
          <ReasonButton label="Split at playhead" reason={playheadIn ? null : "Move the playhead inside this cut."} blockedId={blockedId} onClick={() => a.split(s, now())} />
          <ReasonButton label="Merge with next" reason={last ? "This is the last cut." : null} blockedId={blockedId} onClick={() => a.mergeNext(s)} />
          <ReasonButton label="Re-roll" reason={s.locked ? "Unlock it to re-roll." : null} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
        </div>
        <Refused reason={fail && (fail.op === "split" || fail.op === "merge_next") ? fail.reason : null} />
      </div>

      <div className="stack-tight">
        <div className="row wrap">
          <button type="button" className="btn" aria-pressed={s.locked} disabled={!!blockedId} aria-describedby={blockedId} onClick={() => a.toggleLock(range)}>
            {s.locked ? "Unlock" : "Lock"}
          </button>
          {s.locked && (
            <span className="row locked-note">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="5" y="11" width="14" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              {byHand ? "Locked: set by hand" : "Locked"}
            </span>
          )}
        </div>
      </div>

      <div className="stack-tight">
        <h3 className="side-sub">Motion on this cut</h3>
        <p data-testid="shot-effects">
          {fx.length ? fx.join(", ") : "None"}
          {fx.length > 0 && fxOff && <span className="muted">{" · off in preview"}</span>}
        </p>
      </div>
    </div>
  );
}
