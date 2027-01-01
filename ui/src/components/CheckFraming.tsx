/**
 * Check framing: what a full set in another shape shows of each camera, over the whole window. Cameras on the left, all
 * the camera filmed in the middle with the part that is saved lit, a moment from every song under it. The window is
 * dragged, or moved with the arrow keys. It is the clips' framing too, so a change shows in both.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { api, isAborted, videoApi } from "../api/client";
import type { Framing, FramingCheck, FramingMoment } from "../api/types";
import { useDialogFocus } from "../lib/dialog";
import { clockAt } from "../lib/exportPanel";
import { useAbortScope } from "../lib/useAbortScope";
import { useDialogUndo } from "../lib/useDialogUndo";
import { useSettingSteps } from "../lib/settingSteps";
import { videoChanged } from "../lib/useExportVideo";
import { useFraming } from "../lib/useFraming";
import { useVideoFrame } from "../lib/useVideoFrame";
import "../styles/all-settings.css";
import { Button } from "../ui/Button";
import { useLayer } from "../ui/layers";
import { Notice } from "../ui/Notice";
import { Segmented } from "../ui/Segmented";
import { Skeleton } from "../ui/Skeleton";
import { TileGrid } from "../ui/Tile";
import { useBlurCancel } from "./useWindowDrag";

/** ← → move the window this share of the picture; with ⇧, five times it */
const STEP = 0.01;
const pct = (x: number) => `${x * 100}%`;
const WORDS: Record<Framing["mode"], string> = { fixed: "Fixed", follow: "Follows the DJ" };

type Places = Record<string, Pick<Framing, "mode" | "x">>;

/** All that was changed in here is one step of the screen's own undo, once it is closed. */
function useOneStep(projectId: string, framing: Record<string, Framing>, ready: boolean) {
  const steps = useSettingSteps();
  const first = useRef<Record<string, Framing> | null>(null);
  if (ready) first.current ??= framing;
  const live = useRef({ steps, framing });
  live.current = { steps, framing };
  useEffect(
    () => () => {
      const { steps, framing } = live.current;
      const was: Places = {};
      const is: Places = {};
      for (const [id, a] of Object.entries(first.current ?? {})) {
        const b = framing[id];
        if (!b || (a.mode === b.mode && a.x === b.x)) continue;
        was[id] = { mode: a.mode, x: a.x };
        is[id] = { mode: b.mode, x: b.x };
      }
      if (!Object.keys(is).length) return;
      const put = (to: Places) => async () => {
        await api.patchFraming(projectId, to);
        videoChanged(projectId);
        return true;
      };
      void steps.change("Change the framing", async () => ({ undo: put(was), redo: put(is) }));
    },
    [projectId],
  );
}

export function CheckFraming({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(root);
  useLayer(true, onClose, true);
  const framing = useFraming(projectId);
  useOneStep(projectId, framing.framing, framing.status === "ready");
  useDialogUndo((back) => void (back ? framing.undo() : framing.redo()));
  const [check, setCheck] = useState<FramingCheck | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useAbortScope(projectId);
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const got = await read(() => videoApi.framing(projectId));
      if (mine !== asked.current) return;
      setCheck(got);
      setFailed(false);
    } catch (e) {
      if (mine === asked.current && !isAborted(e)) setFailed(true);
    }
  }, [projectId, read]);
  // where the windows are follows the framing, and the people found
  const from = framing.saving ? null : JSON.stringify([framing.framing, framing.people]);
  useEffect(() => {
    if (from !== null) void load();
  }, [from, load]);

  const [camId, setCamId] = useState<string | null>(null);
  const [song, setSong] = useState<number>(0);
  const cam = check?.cameras.find((c) => c.id === camId) ?? check?.cameras[0];
  const at = Math.min(song, (cam?.moments.length ?? 1) - 1);
  const moment = cam?.moments[at];
  const now = cam && (framing.framing[cam.id] ?? cam.framing);
  const people = cam && (framing.people[cam.id] ?? cam.people);

  return createPortal(
    <div ref={root} className="all-settings check-framing" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="all-head">
        <h2 id={titleId}>Check framing</h2>
        <span className="t-label all-name">Your clips use this framing too.</span>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </header>
      {failed && !check ? (
        <div className="all-failed">
          <Notice tone="error" action={{ label: "Try again", onClick: () => void load() }}>
            Couldn't load the framing.
          </Notice>
        </div>
      ) : !check ? (
        <>
          <Skeleton height={320} />
          <Skeleton height={320} />
        </>
      ) : !cam || !moment || !now ? (
        <p className="t-label all-failed">No camera has a picture in this set yet.</p>
      ) : (
        <>
          <div className="all-presets">
            <TileGrid<string>
              label="Camera"
              min={180}
              value={cam.id}
              options={check.cameras.map((c) => ({ value: c.id, name: c.label, caption: WORDS[(framing.framing[c.id] ?? c.framing).mode] }))}
              onChange={(id) => {
                // the same song on the next camera, where it is in it
                const to = check.cameras.find((c) => c.id === id)?.moments.findIndex((m) => m.song === moment.song) ?? -1;
                setCamId(id);
                setSong(Math.max(0, to));
              }}
            />
          </div>
          <div className="all-middle">
            <Window key={`${cam.id}@${moment.t}`} projectId={projectId} label={cam.label} moment={moment} follows={now.mode === "follow" && people === "done"} onMove={(x) => framing.set(cam.id, { x })} />
            <div className="all-bar">
              <Segmented<Framing["mode"]>
                label={`${cam.label}'s framing`}
                value={now.mode}
                options={[
                  { value: "fixed", label: "Fixed" },
                  { value: "follow", label: "Follow the DJ" },
                ]}
                onChange={(mode) => void framing.set(cam.id, { mode })}
              />
              {now.mode === "follow" && people === "running" && (
                <span className="t-label" role="status">
                  Finding people…
                </span>
              )}
              {now.mode === "follow" && (people === "none" || people === "failed") && (
                <Button title="It holds still until the DJ is found" onClick={() => void framing.findPeople(cam.id)}>
                  {people === "failed" ? "Try finding people again" : "Find people"}
                </Button>
              )}
              <span className="grow" />
              <span className="t-data">{`${at + 1} of ${cam.moments.length}`}</span>
              <Button disabled={at === 0} onClick={() => setSong(at - 1)}>
                Previous
              </Button>
              <Button disabled={at === cam.moments.length - 1} onClick={() => setSong(at + 1)}>
                Next
              </Button>
            </div>
            {framing.error && (
              <p className="field-error" role="alert">
                Couldn't change the framing. Try again.
              </p>
            )}
            <div className="framing-songs">
              <TileGrid<number>
                label="Song"
                min={148}
                value={at}
                options={cam.moments.map((m, i) => ({
                  value: i,
                  name: m.song,
                  caption: clockAt(m.t),
                  picture: (
                    <>
                      <img src={videoApi.frameUrl(projectId, { which: "set", t: m.t, w: 320, whole: true, v: "framing" })} alt="" loading="lazy" style={{ aspectRatio: `${m.src_w} / ${m.src_h}` }} />
                      <span className="vw-dim" style={{ left: 0, width: pct(Math.max(0, m.x - m.half)) }} />
                      <span className="vw-dim" style={{ left: pct(m.x + m.half), right: 0 }} />
                    </>
                  ),
                }))}
                onChange={setSong}
              />
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

/** All the camera filmed at the moment, with the part that is saved lit. */
function Window({ projectId, label, moment, follows, onMove }: { projectId: string; label: string; moment: FramingMoment; follows: boolean; onMove: (x: number) => Promise<boolean> }) {
  const frame = useVideoFrame(projectId, { which: "set", t: moment.t, w: Math.min(moment.src_w, 1600), whole: true }, "framing");
  const [moved, setMoved] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const letGo = () => {
    drag.current = null;
    setDragging(false);
  };
  const putBack = () => {
    letGo();
    setMoved(null);
  };
  useLayer(dragging, putBack); // Esc
  useBlurCancel(dragging, putBack);
  const drag = useRef<{ x0: number; width: number; from: number } | null>(null);
  // let go of once the engine has said where it is, also when that is where it was
  useEffect(() => setMoved(null), [moment]);
  const x = moved ?? moment.x;
  const why = moment.own ? "This cut has its own framing." : follows ? "The window follows the DJ." : moment.half >= 0.5 ? "All of it shows." : null;
  const clamp = (v: number) => Math.round(Math.min(1 - moment.half, Math.max(moment.half, v)) * 1e4) / 1e4;
  const go = (v: number) => {
    const to = clamp(v);
    if (to === clamp(moment.x)) return setMoved(null);
    setMoved(to);
    void onMove(to).then((ok) => ok || setMoved(null));
  };
  const size = moment.src_w / moment.src_h;
  const style = { aspectRatio: `${moment.src_w} / ${moment.src_h}`, width: `min(100cqw, 100cqh * ${size})` };
  return (
    <div className="all-stage" data-zoom="fit" aria-busy={!!frame.next || undefined}>
      {frame.failed && !frame.next && (
        <p className="t-label" role="status">
          {frame.failed}
        </p>
      )}
      {!frame.shown && !(frame.failed && !frame.next) && <span className="skeleton all-frame-wait" style={style} role="status" aria-label="Drawing the frame" />}
      <div className="all-frame" hidden={!frame.shown} style={style}>
        {[frame.shown, frame.next].map(
          (src, i) => src && <img key={src} src={src} hidden={i === 1} alt={`${label} at ${clockAt(moment.t)}`} onLoad={() => frame.loaded(src)} onError={() => frame.broken(src)} />,
        )}
        <div
          className={why ? "framing-window off" : "framing-window"}
          role="slider"
          aria-label={`What shows of ${label}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(x * 100)}
          aria-valuetext={why ?? `${Math.round(x * 100)}% across`}
          aria-disabled={!!why || undefined}
          title={why ?? "Drag to choose what shows"}
          tabIndex={0}
          onKeyDown={(e: KeyboardEvent) => {
            if (why || e.metaKey || e.ctrlKey || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
            e.preventDefault();
            go(x + (e.key === "ArrowRight" ? 1 : -1) * STEP * (e.shiftKey ? 5 : 1));
          }}
          onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
            if (why || e.button !== 0) return;
            drag.current = { x0: e.clientX, width: e.currentTarget.getBoundingClientRect().width || 1, from: x };
            setDragging(true);
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e: PointerEvent) => {
            const d = drag.current;
            if (d) setMoved(clamp(d.from + (e.clientX - d.x0) / d.width));
          }}
          onPointerUp={() => {
            if (!drag.current) return;
            letGo();
            go(x);
          }}
          onPointerCancel={putBack}
        >
          <span className="vw-dim" style={{ left: 0, width: pct(Math.max(0, x - moment.half)) }} />
          <span className="vw-dim" style={{ left: pct(x + moment.half), right: 0 }} />
          <span className="vw-window" style={{ left: pct(x - moment.half), width: pct(2 * moment.half) }} />
          {why && !follows && <span className="vw-chip vw-following">{why}</span>}
        </div>
      </div>
    </div>
  );
}
