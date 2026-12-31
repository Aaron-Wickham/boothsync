/** One cut (spec §5.2): length, camera, split, merge, lock, re-cut. Every hand change locks the cut. */
import type { Grid, Project, Shot } from "../../api/types";
import { gridBeats } from "../../lib/cutsEdit";
import { cameraColor, cameraReuses } from "../../lib/edit";
import { effectLabels } from "../../lib/effects";
import { clockWords, footageIn, placedBlocks, plural } from "../../lib/editPanel";
import { whyText } from "../../lib/ladder";
import { recordingLabel } from "../../lib/recordingLabel";
import { shotLabel } from "../../lib/shotLabel";
import { fmtRange } from "../../lib/songMap";
import type { CoverageBlock } from "../../lib/timeline";
import CamChip from "../CamChip";
import { CamPicture } from "../CameraCard";
import { uncovered } from "../EditLane";
import { roleLabel } from "../Lane";
import { IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Row } from "../../ui/Row";
import { Rows } from "../../ui/Rows";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Tile, TileGrid } from "../../ui/Tile";
import { Note } from "../Note";
import type { CutAiming } from "../../lib/useCutAim";
import { AimSection } from "./AimSection";
import { ReasonButton, Refused, rowsKey, useLadderScope } from "./controls";
import { ShuffleButton } from "./Shuffle";
import type { LevelCtx } from "./levels";

/** The cut length presets (beats); a length in use that isn't one shows as a choice of its own. */
const CUT_LENGTHS = [1, 2, 4, 8, 16];

const spans = (blocks: CoverageBlock[] | undefined): [number, number][] => placedBlocks(blocks).map((b) => [b.start, b.end]);

export interface CutProps {
  c: LevelCtx;
  shot: Shot;
  /** camera id -> coverage blocks */
  blocks: Record<string, CoverageBlock[]>;
  /** the beat grid (null: no analysis, no length controls) */
  grid: Grid | null;
  /** the playhead is inside this cut (Split here) and where it is */
  playheadIn: boolean;
  now: () => number;
  /** Effects in preview is off */
  fxOff?: boolean;
  /** where a 360 angle looks in this cut */
  aiming?: CutAiming;
}

const sentence = (t: string) => t[0].toUpperCase() + t.slice(1);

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
  return `No camera has footage from ${clockWords(from)} to ${clockWords(to)}. The picture is blank there.`;
}

export function CutLevel({ c, shot: s, blocks, grid, playheadIn, now, fxOff, aiming }: CutProps) {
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
  // a length the engine refused is said where it was asked for, so its row stays open
  const refusedLength = fail && (fail.op === "set_length" || fail.op === "move_edge") ? fail.reason : null;
  const scope = useLadderScope();
  const aim = aiming?.of(s, false);
  // changed by hand (length, split, merge, a moved edge, a camera), not just locked: an edge it placed, or one done this session
  const byHand = a.handCuts.some((t) => Math.abs(t - s.start) < 1e-6) || s.cut === "hand" || shots[i + 1]?.cut === "hand";
  const why = whyText(s, c.data);
  // the line says the beats once: "Every 8 beats in Song 2" → "in Song 2" after "8 beats"
  const shortWhy = (beats ? why.replace(/^Every \d+ beats(?: in | · )?/, "") : why) || "on the beat";
  const fact = [beats ? plural(beats, "beat") : `${(s.end - s.start).toFixed(2)} s`, shortWhy.charAt(0).toLowerCase() + shortWhy.slice(1)].join(" · ");
  const full = `${beats ? `${plural(beats, "beat")} · ` : ""}${(s.end - s.start).toFixed(2)} s · Liveliness ${Math.round(s.alive * 100)} · Why here: ${why}`;
  const recLine = l.camera && rec ? `Recording ${recordingLabel(rec, l.camera, project).name}${l.suffix ? ` · ${l.suffix}` : ""}` : null;
  return (
    <>
      <div className="level-head">
        <p className="t-data">{fmtRange(s.start, s.end)}</p>
        <p className="t-caption" title={full}>
          <span aria-hidden="true">{fact}</span>
          <span className="sr-only">{full}</span>
        </p>
        <IconButton
          className="cut-lock"
          aria-pressed={s.locked}
          label={s.locked ? "Unlock" : "Lock"}
          title={s.locked ? (byHand ? "Locked: set by hand" : "Locked") : "Lock this cut"}
          disabled={!!blockedId}
          aria-describedby={blockedId}
          onClick={() => a.toggleLock(range)}
        >
          <Icon name={s.locked ? "lock" : "unlock"} />
        </IconButton>
        {s.locked && <span className="sr-only">{byHand ? "Locked: set by hand" : "Locked"}</span>}
      </div>
      {s.flags.length > 0 && (
        <ul className="reasons">
          {s.flags.includes("no_footage") && <Note as="li" level="warn">{noFootageWords(s, c, blocks)}</Note>}
          {s.flags.includes("held_unsure") && <Note as="li">Held through a stretch where the beat is unsure: there's no safe place to cut.</Note>}
          {s.flags.includes("held_frame") && <Note as="li">No camera has picture here. A still frame holds.</Note>}
          {s.flags.includes("held_ratio") && <Note as="li">Held longer to keep the camera mix on target.</Note>}
          {s.flags.includes("only_footage") && <Note as="li">{`${l.label || "This camera"} is set to 0% but is the only camera with footage here.`}</Note>}
        </ul>
      )}

      <Rows first="Camera" storageKey={rowsKey("cuts", false, scope)}>
        <Section title="Camera" value={l.label || "None"}>
          <CutCameraTiles project={project} shot={s} blocks={blocks} label="Camera" disabled={!!blockedId} describedBy={blockedId} recLine={recLine} onPick={(id) => a.setCamera(s, id)} />
          <span className="sr-only">Choosing a camera locks the cut.</span>
          {recLine && <span className="sr-only">{recLine}</span>}
        </Section>
        {aiming && aim && <AimSection aiming={aiming} a={aim} project={project} disabled={!!blockedId} describedBy={blockedId} refused={fail?.op === "set_aim" ? fail.reason : null} />}
        {beats !== null && (
          <Section title="Length" value={plural(beats, "beat")} hold={refusedLength != null} tip="Changing the length locks the cut. You can also drag its edges on the timeline; they snap to the beat.">
            <div className="seg-unit">
              <Segmented
                label="Cut length in beats"
                options={[...new Set([...CUT_LENGTHS, beats])].sort((x, y) => x - y).map((n) => ({ value: n, label: String(n), title: plural(n, "beat") }))}
                value={beats}
                onChange={(n) => {
                  if (n !== beats) a.setLength(s, n);
                }}
                disabled={!!blockedId}
                describedBy={blockedId}
              />
              <span className="t-label">beats</span>
            </div>
            <Refused reason={refusedLength} />
          </Section>
        )}
      </Rows>

      <div className="group">
        <div className="btn-row" data-tour="reroll">
          <ReasonButton label="Split here" reason={playheadIn ? null : "Move the playhead inside this cut."} blockedId={blockedId} onClick={() => a.split(s, now())} />
          <ReasonButton label="Merge with next" reason={last ? "This is the last cut." : null} blockedId={blockedId} onClick={() => a.mergeNext(s)} />
          <ReasonButton icon="reroll" label="Re-cut" reason={s.locked ? "Unlock it to re-cut." : null} blockedId={blockedId} onClick={() => a.rerollRange(range)} />
          <ShuffleButton project={project} clipId={c.view.clip?.id ?? null} range={range} actions={a} reason={s.locked ? "Unlock it to re-cut." : null} blockedId={blockedId} />
        </div>
        <Refused reason={fail && (fail.op === "split" || fail.op === "merge_next") ? fail.reason : null} />
      </div>

      <Row label="Motion" aligned>
        <span data-testid="shot-effects">
          {fx.length ? sentence(fx.map((l) => l.replace(/^Motion \((.*)\)$/, "$1")).join(", ")) : "None"}
          {fx.length > 0 && fxOff && <span className="muted">{" · off in preview"}</span>}
        </span>
      </Row>
    </>
  );
}

/**
 * A cut's camera as picture tiles, two across: each camera's frame, its chip and name, and whether it has footage
 * in this cut. One with footage for part of the cut can be chosen (another fills the rest); one with none can't.
 * Shared by the Cuts panel's cut level and the cut inspector, so a camera is never picked from a pill row.
 */
export function CutCameraTiles({
  project,
  shot: s,
  blocks,
  label,
  disabled,
  describedBy,
  recLine,
  onPick,
}: {
  project: Project;
  shot: Shot;
  blocks: Record<string, CoverageBlock[]>;
  label: string;
  disabled?: boolean;
  describedBy?: string;
  /** the recording on screen, as the chosen tile's tooltip */
  recLine?: string | null;
  onPick: (cameraId: string) => void;
}) {
  return (
    <TileGrid label={label}>
      {project.cameras.map((cam, n) => {
        const has = footageIn(blocks[cam.id], s);
        const partial = has === "part";
        const on = cam.id === s.camera_id;
        const none = has === "none" && !on; // the engine would show another camera throughout
        return (
          <Tile
            key={cam.id}
            name={cam.label}
            caption={none ? "No footage in this cut" : partial ? "Covers part of it" : roleLabel(cam.role)}
            picture={<CamPicture project={project} camera={cam} />}
            badge={<CamChip n={n + 1} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />}
            title={on && recLine ? recLine : none ? "No footage in this cut" : partial ? "No footage for part of it" : undefined}
            selected={on}
            disabled={disabled || none}
            describedBy={describedBy}
            onClick={() => !on && onPick(cam.id)}
          />
        );
      })}
    </TileGrid>
  );
}
