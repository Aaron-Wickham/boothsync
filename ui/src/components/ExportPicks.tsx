/** Export's first column: the full video and the clips, each a tile to tick. */
import type { Clip } from "../api/types";
import { cardState, clipTime, exportableClips, tileName, bestFirst } from "../lib/clipsStep";
import { unsaved, type PicksHook } from "../lib/exportPicks";
import { formatDuration } from "../lib/timecode";
import { useVideoFrame } from "../lib/useVideoFrame";
import { EmptyState } from "../ui/EmptyState";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Panel } from "../ui/Panel";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Skeleton } from "../ui/Skeleton";
import { ClipThumb } from "./clips/ClipCard";
import { Link } from "react-router-dom";

const Tick = () => (
  <span className="pick-tick-box" aria-hidden="true">
    <Icon name="check" />
  </span>
);

/** One finished frame of the full video, from its middle. `made`: what it is drawn from. */
export function SetStill({ projectId, seconds, made }: { projectId: string; seconds: number; made: string | null }) {
  const frame = useVideoFrame(projectId, { which: "set", t: seconds / 2, w: 640, mark: false }, made);
  return (
    <span className="set-still">
      {!frame.shown && frame.failed && <span className="clip-thumb-none">No picture</span>}
      {frame.shown && <img src={frame.shown} alt="" onError={() => frame.broken(frame.shown!)} />}
      {frame.next && <img src={frame.next} alt="" hidden onLoad={() => frame.loaded(frame.next!)} onError={() => frame.broken(frame.next!)} />}
    </span>
  );
}

export interface ClipBank {
  status: "loading" | "ready" | "failed";
  clips: Clip[];
  onRetry: () => void;
  thumbColor: (c: Clip) => string;
}

export function WhatToSave({ projectId, picks, seconds, videoDone, made, bank, disabled }: {
  projectId: string;
  picks: PicksHook;
  /** how long the full video is */
  seconds: number;
  videoDone: boolean;
  made: string | null;
  /** null: this screen has only the full video */
  bank: ClipBank | null;
  disabled?: boolean;
}) {
  const clips = bank ? [...bank.clips].sort(bestFirst) : [];
  const can = exportableClips(clips);
  const on = new Set(picks.clips.map((c) => c.id));
  const fresh = can.filter(unsaved);
  const same = (l: Clip[]) => l.length === on.size && l.every((c) => on.has(c.id));
  const sets: RadioOption<"all" | "new" | "none" | "some">[] = [
    { value: "all", label: "All" },
    ...(fresh.length && fresh.length < can.length ? [{ value: "new" as const, label: "Not saved yet" }] : []),
    { value: "none", label: "None" },
  ];
  const which = on.size === 0 ? "none" : same(can) ? "all" : same(fresh) ? "new" : "some";
  const flip = (id: string) => picks.setClips(on.has(id) ? [...on].filter((x) => x !== id) : [...on, id]);
  return (
    <Panel title="What to save" className="export-picks">
      <button type="button" className="save-tile full" role="checkbox" aria-checked={picks.full} aria-label="Full video" disabled={disabled} onClick={() => picks.setFull(!picks.full)}>
        <SetStill projectId={projectId} seconds={seconds} made={made} />
        <span className="save-tile-text">
          <span className="save-tile-name">Full video</span>
          <span className="t-caption">{`${formatDuration(Math.round(seconds))}${videoDone ? " · saved" : ""}`}</span>
        </span>
        <Tick />
      </button>
      {bank && (
        <section className="group" aria-label="Clips">
          <div className="save-clips-head">
            <h3 className="t-heading">Clips</h3>
            {can.length > 0 && <span className="t-label">{`${on.size} of ${can.length}`}</span>}
            <span className="grow" />
            {can.length > 0 && (
              <Segmented
                label="Which clips"
                size="sm"
                options={sets}
                value={which}
                disabled={disabled}
                onChange={(v) => picks.setClips(v === "all" ? can.map((c) => c.id) : v === "new" ? fresh.map((c) => c.id) : [])}
              />
            )}
          </div>
          {bank.status === "failed" ? (
            <Notice tone="error" action={{ label: "Try again", onClick: bank.onRetry }}>
              Couldn't load your clips.
            </Notice>
          ) : bank.status === "loading" && !clips.length ? (
            <div className="save-clips" aria-hidden="true">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} height={76} />
              ))}
            </div>
          ) : !clips.length ? (
            <EmptyState
              icon="clips"
              title="No clips yet"
              action={
                <Link className="btn" to={`/p/${projectId}/clips`}>
                  Go to Clips
                </Link>
              }
            />
          ) : (
            <div className="save-clips">
              {clips.map((c) => {
                const { song, part } = tileName(c.name);
                const off = !can.includes(c);
                const state = off ? cardState(c).text : unsaved(c) ? null : "saved";
                return (
                  <button key={c.id} type="button" className="save-tile clip" role="checkbox" aria-checked={on.has(c.id)} aria-label={c.name} aria-describedby={`save-${c.id}`} disabled={disabled || off} onClick={() => flip(c.id)}>
                    <ClipThumb projectId={projectId} clip={c} color={bank.thumbColor(c)} />
                    <span className="save-tile-text">
                      <span className="save-tile-name">{song}</span>
                      <span id={`save-${c.id}`} className="t-caption">
                        {[part, clipTime(c), state].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {!off && <Tick />}
                  </button>
                );
              })}
            </div>
          )}
          {clips.length > can.length && (
            <div className="btn-row">
              <Link className="btn sm ghost" to={`/p/${projectId}/clips`}>
                Fix them on Clips
              </Link>
            </div>
          )}
        </section>
      )}
    </Panel>
  );
}

/** Nothing ticked: the settings' place says so. */
export const NothingPicked = () => (
  <div className="panel export-nothing" role="status">
    <p className="t-title">Nothing picked</p>
    <p className="t-label">Tick the full video or a clip.</p>
  </div>
);
