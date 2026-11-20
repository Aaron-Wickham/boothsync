/**
 * How much of the Motion zoom each camera's cuts take (engine project/models.py camera_zoom): Full, Half or
 * Off. Until the user picks one, it follows the camera's mount: Fixed Full, Gimbal Half, Handheld Off.
 */
import type { Camera, CameraZoom, Motion } from "../api/types";

export const ZOOM_FACTOR: Record<CameraZoom, number> = { full: 1, half: 0.5, off: 0 };
export const MOUNT_ZOOM: Record<Motion, CameraZoom> = { fixed: "full", gimbal: "half", mobile: "off" };
export const CAMERA_ZOOMS: { value: CameraZoom; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "half", label: "Half" },
  { value: "off", label: "Off" },
];

/** The camera's zoom: its own, else its mount's. */
export const cameraZoom = (cam: Pick<Camera, "motion" | "zoom">): CameraZoom => cam.zoom ?? MOUNT_ZOOM[cam.motion] ?? "full";

/** Each camera's multiplier by id (a camera not in it takes 1). */
export function cameraZoomMap(cameras: Pick<Camera, "id" | "motion" | "zoom">[]): Record<string, number> {
  return Object.fromEntries(cameras.map((c) => [c.id, ZOOM_FACTOR[cameraZoom(c)]]));
}
