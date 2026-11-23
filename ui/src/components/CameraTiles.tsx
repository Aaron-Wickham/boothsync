/**
 * A camera choice as small picture tiles, two across: the camera's picture, then its number and name on one line
 * under it (a long name wraps to a second line, never cut off). A radiogroup like `Segmented`: arrow keys move and
 * pick, a tile's name is the camera's name.
 */
import { useRef, useState } from "react";
import type { Camera } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import CamChip from "./CamChip";

export interface CameraTileOption {
  id: string;
  /** tooltip (why it can't be picked, or what it hears) */
  title?: string;
  disabled?: boolean;
}

/** One frame of the camera's footage, once a recording has a proxy (Import's camera picture). */
export function TilePicture({ projectId, camera }: { projectId: string; camera: Camera }) {
  const ready = camera.recordings.filter((r) => r.proxy_path);
  const v = ready.map((r) => r.id).join(".");
  const [broken, setBroken] = useState<string | null>(null);
  const show = ready.length > 0 && broken !== v;
  return (
    <span className={`cam-tile-pic${show ? "" : " none"}`} aria-hidden="true">
      {show && <img src={`/api/projects/${projectId}/cameras/${camera.id}/thumb?v=${v}`} alt="" loading="lazy" decoding="async" onError={() => setBroken(v)} />}
    </span>
  );
}

export function CameraTiles({
  label,
  projectId,
  cameras,
  options,
  value,
  onChange,
  disabled,
  describedBy,
}: {
  label: string;
  projectId: string;
  /** every camera in the project (numbers and colours count from it) */
  cameras: Camera[];
  /** the tiles, in order */
  options: CameraTileOption[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tiles = options.flatMap((o) => {
    const cam = cameras.find((c) => c.id === o.id);
    return cam ? [{ ...o, cam }] : [];
  });
  const firstOn = tiles.findIndex((t) => !t.disabled);
  const none = !tiles.some((t) => t.id === value);
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    let n = i;
    for (let k = 0; k < tiles.length; k++) {
      n = (n + d + tiles.length) % tiles.length;
      if (!tiles[n].disabled) break;
    }
    if (n === i || tiles[n].disabled) return;
    onChange(tiles[n].id);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  return (
    <div className="cam-choice" role="radiogroup" aria-label={label} aria-describedby={describedBy} ref={ref}>
      {tiles.map((t, i) => {
        const on = t.id === value;
        const off = disabled || t.disabled;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={on}
            className={`cam-choice-tile${on ? " on" : ""}`}
            title={t.title}
            disabled={off}
            tabIndex={on || (none && i === firstOn) ? 0 : -1}
            onClick={() => !on && onChange(t.id)}
            onKeyDown={(e) => move(e, i)}
          >
            <TilePicture projectId={projectId} camera={t.cam} />
            <span className="cam-choice-name">
              <CamChip n={cameraNumber(cameras, t.id)} color={cameraColor(cameras, t.id)} reuse={cameraReuses(cameras, t.id)} />
              <span>{t.cam.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
