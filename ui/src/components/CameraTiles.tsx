/**
 * A camera choice as picture tiles (`TileGrid`), two across: the camera's picture with its number on the corner,
 * and its name under it (a long name wraps to a second line, never cut off).
 */
import { useState } from "react";
import { playsOriginal } from "../lib/originalPlayer";
import type { Camera, RoomSound } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import { TileGrid } from "../ui/Tile";
import CamChip from "./CamChip";
import RoomWave from "./RoomWave";
import { seenFrom360, viewKey, viewOf360 } from "../lib/sphere";

export interface CameraTileOption {
  id: string;
  /** another name than the camera's own: a 360 camera's, where it isn't about one angle */
  name?: string;
  /** tooltip (why it can't be picked, or what it hears) */
  title?: string;
  disabled?: boolean;
}

/** One frame of the camera's footage, once a recording has a proxy (Import's camera picture). */
export function TilePicture({ projectId, camera }: { projectId: string; camera: Camera }) {
  const ready = camera.recordings.filter((r) => r.proxy_path || playsOriginal(r) || seenFrom360(r));
  const looks = viewOf360(camera.recordings[0]);
  const v = ready.map((r) => r.id).join(".") + (looks ? `@${viewKey(looks)}` : "");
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
  rooms = [],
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
  /** room sounds among the options: the shape of their sound, no number */
  rooms?: RoomSound[];
  /** the tiles, in order */
  options: CameraTileOption[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <TileGrid
      label={label}
      describedBy={describedBy}
      disabled={disabled}
      value={value}
      onChange={onChange}
      options={options.flatMap((o) => {
        const room = rooms.find((r) => r.id === o.id);
        if (room) return [{ value: o.id, name: room.label, title: o.title, disabled: o.disabled, picture: <RoomWave projectId={projectId} recordings={room.recordings} /> }];
        const cam = cameras.find((c) => c.id === o.id);
        if (!cam) return [];
        return [
          {
            value: o.id,
            name: o.name ?? cam.label,
            title: o.title,
            disabled: o.disabled,
            picture: <TilePicture projectId={projectId} camera={cam} />,
            badge: <CamChip n={cameraNumber(cameras, o.id)} color={cameraColor(cameras, o.id)} reuse={cameraReuses(cameras, o.id)} />,
          },
        ];
      })}
    />
  );
}
