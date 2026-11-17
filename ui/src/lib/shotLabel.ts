import type { Camera, Project, Shot } from "../api/types";
import { cameraColor, cameraNumber, cameraReuses } from "./edit";
import { recordingLabel } from "./recordingLabel";

/** What a shot is called on screen: the camera's chip, its label, and the folder when recording names repeat. */
export interface ShotLabel {
  camera: Camera | null;
  /** 1-based camera number (the chip), null for no camera or a camera that is gone */
  number: number | null;
  /** `var(--cam-n)` */
  color: string;
  /** camera 7 and up wear the pattern lines */
  reuse: boolean;
  label: string;
  /** `.rec-suffix` text: only when another recording of the camera has the same file name */
  suffix: string | null;
}

export function shotLabel(shot: Pick<Shot, "camera_id" | "recording_id">, project: Pick<Project, "cameras"> & Partial<Project>): ShotLabel {
  const camera = project.cameras.find((c) => c.id === shot.camera_id) ?? null;
  const rec = camera?.recordings.find((r) => r.id === shot.recording_id);
  return {
    camera,
    number: cameraNumber(project.cameras, shot.camera_id),
    color: cameraColor(project.cameras, shot.camera_id),
    reuse: cameraReuses(project.cameras, shot.camera_id),
    label: camera?.label ?? "",
    suffix: camera && rec ? recordingLabel(rec, camera, project as Project).suffix : null,
  };
}
