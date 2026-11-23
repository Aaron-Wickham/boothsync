/**
 * A camera whose picture shape is far from the sequence's (a portrait phone in a landscape set): the engine
 * leaves it out of the full set's automatic edit unless "Use in the full set" is on (engine edit/guard.py).
 */
import type { Camera, Project } from "../api/types";

/**
 * aspects further apart than this factor are "odd": portrait 9:16 in 16:9 is 3.2, square 1.78; a GoPro's full
 * 8:7 sensor (1.56) and 4:3 (1.33) are landscape cameras that crop to fill, so they stay in
 */
export const ODD_ASPECT = 1.6;

export function oddShape(project: Pick<Project, "settings">, camera: Pick<Camera, "recordings">): boolean {
  const sw = project.settings?.width ?? 3840;
  const sh = project.settings?.height ?? 2160;
  if (!sw || !sh) return false;
  const seq = sw / sh;
  return camera.recordings.some((r) =>
    (r.media ?? []).some((m) => {
      if (!m.width || !m.height) return false;
      const k = m.width / m.height / seq;
      return Math.max(k, 1 / k) > ODD_ASPECT;
    }),
  );
}

/** Whether the camera is in the full set's automatic edit: its own switch, else by its shape. */
export function inFullSet(project: Pick<Project, "settings">, camera: Pick<Camera, "recordings" | "full_set">): boolean {
  return camera.full_set ?? !oddShape(project, camera);
}
