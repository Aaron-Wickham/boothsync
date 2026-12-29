import { NAME_LIMIT } from "../lib/path";

/** Folders a camera writes its clips into: never a name a person gave the camera. */
const CARD_FOLDER = /^(DCIM|PRIVATE|M4ROOT|CLIP|STREAM|AVCHD|BDMV|\d{3}[A-Z0-9_]{5})$/i;
/** Places, not names: a path that ends here has no folder worth a camera's name. */
const PLACE = /^(Volumes|Users|home|Desktop|Documents|Downloads|Movies|Untitled)$/i;
const VIDEO_FILE = /\.[a-z0-9]{2,4}$/i;

/**
 * The name a camera takes from the footage it was given: the folder the user keeps it in ("GOPRO 2" for
 * /Volumes/T7/SET 014/GOPRO 2/DCIM/100GOPRO/GX010021.MP4, or for that folder itself). Null when the path has no
 * such folder (a file on the Desktop, a bare volume).
 */
export function cameraNameFromPaths(paths: string[]): string | null {
  const first = paths[0];
  if (!first) return null;
  const parts = first.split("/").filter(Boolean);
  if (parts.length && VIDEO_FILE.test(parts[parts.length - 1])) parts.pop();
  while (parts.length && CARD_FOLDER.test(parts[parts.length - 1])) parts.pop();
  const name = parts[parts.length - 1]?.trim();
  // /Volumes/T7 and /Users/me are places too: a name needs a folder under them
  if (!name || PLACE.test(name) || parts.length < 3) return null;
  return name.slice(0, NAME_LIMIT);
}

/** The engine's own name for a new camera ("Cam 3"): one nobody typed, so the footage's folder may replace it. */
export const isDefaultCameraName = (label: string): boolean => /^Cam \d+$/.test(label.trim());
