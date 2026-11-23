/**
 * Shuffle with choices: a few different ways to cut a stretch, shown before one is kept. "Shuffle…" asks
 * the engine for up to three cuts of the range (nothing is saved), shows them side by side as small
 * filmstrips (a few frames of each, the cameras as a thin bar), and "Use this" keeps one: the range is cut
 * again from that choice's seed, one undo step. Locked cuts stay, as with Re-roll.
 */
import { useEffect, useId, useRef, useState } from "react";
import { api, ApiError, shuffleEdit } from "../../api/client";
import type { EditRange, Project, Shot, ShuffleResult } from "../../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../../lib/edit";
import { plural } from "../../lib/editPanel";
import { toRecording } from "../../lib/syncMap";
import type { EditActions } from "../../lib/useEditActions";
import { Dialog } from "../../ui/Dialog";
import CamChip from "../CamChip";
import { Icon } from "../../ui/Icon";
import "../../styles/cutfeatures.css";

/** How many frames each choice shows. */
export const FRAMES = 4;

/** Up to `n` shots spread across the choice, in order (all of them when there are no more). */
export function pickFrames<T>(shots: T[], n = FRAMES): T[] {
  if (shots.length <= n) return shots;
  const out: T[] = [];
  for (let k = 0; k < n; k++) out.push(shots[Math.round((k * (shots.length - 1)) / (n - 1))]);
  return out;
}

/** The picture of a shot at its middle: the recording's still there (a held frame: its held time). */
export function shotStill(project: Pick<Project, "id" | "sync">, s: Shot): string | null {
  if (!s.recording_id) return null;
  const sync = project.sync[s.recording_id];
  if (s.hold != null) return api.stillUrl(project.id, s.recording_id, s.hold);
  if (!sync) return null;
  return api.stillUrl(project.id, s.recording_id, Math.max(0, toRecording(sync, (s.start + s.end) / 2)));
}

type State = { kind: "loading" } | { kind: "ready"; result: ShuffleResult } | { kind: "failed"; reason: string };

/** "Shuffle…" beside a Re-roll, with its reason when it can't. */
export function ShuffleButton({ project, clipId, range, actions, reason, blockedId }: { project: Project; clipId: string | null; range: EditRange; actions: EditActions; reason: string | null; blockedId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* its reason is the Re-roll's beside it (the same one), so it is not said twice on screen */}
      <button type="button" className="btn ghost" disabled={!!blockedId || !!reason} aria-describedby={blockedId} aria-description={!blockedId && reason ? reason : undefined} title={reason ?? "Three other ways to cut this. Pick one."} onClick={() => setOpen(true)}>
        <Icon name="reroll" />
        Shuffle…
      </button>
      {open && <ShuffleDialog project={project} clipId={clipId} range={range} actions={actions} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ShuffleDialog({ project, clipId, range, actions, onClose }: { project: Project; clipId: string | null; range: EditRange; actions: EditActions; onClose: () => void }) {
  const uid = useId();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [tries, setTries] = useState(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    setState({ kind: "loading" });
    shuffleEdit(project.id, range.start, range.end, clipId).then(
      (result) => live.current && setState({ kind: "ready", result }),
      (e: unknown) => live.current && setState({ kind: "failed", reason: e instanceof ApiError && e.detail ? e.detail : "Couldn't reach the engine." }),
    );
    return () => {
      live.current = false;
    };
  }, [project.id, clipId, range.start, range.end, tries]);

  const choices = state.kind === "ready" ? state.result.choices : [];
  const keep = (seed: number, n: number) => {
    // the range as asked: the engine widens it the same way again, so the kept cut is the one shown
    actions.keepShuffle(range, seed, n);
    onClose();
  };
  return (
    <Dialog
      title="Shuffle"
      onClose={onClose}
      describedBy={`${uid}-what`}
      actions={
        <>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <p className="muted" id={`${uid}-what`}>
        {state.kind === "ready" && choices.length === 0 ? "No other way to cut this stretch." : "Pick one. Locked cuts stay."}
      </p>
      {state.kind === "loading" && (
        <ul className="shuffle-choices shuffle-loading" aria-busy="true" aria-label="Finding choices…">
          {[0, 1, 2].map((k) => (
            <li key={k} className="shuffle-choice skeleton" aria-hidden="true" />
          ))}
        </ul>
      )}
      {state.kind === "failed" && (
        <div className="notice error row">
          <p className="grow">{`Couldn't shuffle. ${state.reason}`}</p>
          <button type="button" className="btn" onClick={() => setTries((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}
      {choices.length > 0 && (
        <ul className="shuffle-choices" style={{ ["--choices" as string]: choices.length }} aria-label="Choices">
          {choices.map((ch, i) => (
            <Choice key={ch.seed} n={i + 1} shots={ch.shots} project={project} start={state.kind === "ready" ? state.result.start : range.start} end={state.kind === "ready" ? state.result.end : range.end} onUse={() => keep(ch.seed, ch.shots.length)} />
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function Choice({ n, shots, project, start, end, onUse }: { n: number; shots: Shot[]; project: Project; start: number; end: number; onUse: () => void }) {
  const id = useId();
  const cams = new Set(shots.map((s) => s.camera_id).filter(Boolean));
  const len = Math.max(1e-6, end - start);
  // a "continue" piece is the camera before carrying on into its next file, not a cut: one shot with it
  const runs: Shot[] = [];
  for (const s of shots) {
    const last = runs[runs.length - 1];
    if (s.cut === "continue" && last) runs[runs.length - 1] = { ...last, end: s.end };
    else runs.push(s);
  }
  const meta = [plural(runs.length, "cut"), plural(cams.size, "camera")];
  return (
    <li className="shuffle-choice" aria-labelledby={`${id}-name`} data-testid={`choice-${n}`}>
      <span className="shuffle-choice-name" id={`${id}-name`}>{`Choice ${n}`}</span>
      <div className="shuffle-bar" aria-hidden="true">
        {runs.map((s) => {
          const a = Math.max(start, s.start);
          const b = Math.min(end, s.end);
          return <span key={s.start} style={{ width: `${((b - a) / len) * 100}%`, ["--shot-color" as string]: cameraColor(project.cameras, s.camera_id) }} />;
        })}
      </div>
      <div className="shuffle-strip">
        {pickFrames(shots.filter((s) => s.cut !== "continue")).map((s) => {
          const cam = project.cameras.find((c) => c.id === s.camera_id);
          const src = shotStill(project, s);
          const name = cam?.label ?? "No camera";
          return (
            <div key={s.start} className="shuffle-frame" style={{ ["--shot-color" as string]: cameraColor(project.cameras, s.camera_id) }} title={name}>
              {src && <img src={src} alt={name} loading="lazy" />}
              {cam && <CamChip n={cameraNumber(project.cameras, cam.id)} color={cameraColor(project.cameras, cam.id)} reuse={cameraReuses(project.cameras, cam.id)} />}
            </div>
          );
        })}
      </div>
      {/* each fact whole: the line breaks between them, never inside one */}
      <p className="muted shuffle-choice-meta" data-testid="choice-meta">
        {meta.map((m, i) => (
          <span key={m} className="nowrap">
            {i > 0 && " · "}
            {m}
          </span>
        ))}
      </p>
      <button type="button" className="btn" aria-label={`Use choice ${n}`} onClick={onUse}>
        Use this
      </button>
    </li>
  );
}
