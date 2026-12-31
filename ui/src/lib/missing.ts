/** Why a recording or the music can't be read: its drive is away, or the file itself was moved or deleted. */
import type { LocateAnswer, LocateLeft, Project, Recording } from "../api/types";
import { baseName, lengthLabel } from "./mediaWarnings";
import { soundRows } from "./roomSound";

/** Its drive is there and the file isn't. An engine that doesn't say reads as a drive that is away. */
export const recGone = (r: Pick<Recording, "offline" | "missing" | "drive_away">): boolean => r.offline && !!r.missing?.length && !r.drive_away;
export const musicGone = (p: Pick<Project, "master_offline" | "master_drive_away">): boolean => p.master_offline && !p.master_drive_away;

/** Why the music can't play or sync, and the way out. */
export const musicOfflineText = (p: Pick<Project, "master_offline" | "master_drive_away">): string =>
  musicGone(p) ? "The music was moved or deleted." : "The music is offline. Connect its drive.";

/** The files of a recording that aren't there, the first one named. */
export const missingFiles = (r: Pick<Recording, "files" | "missing">): string[] => (r.missing?.length ? r.missing : r.files);

/** Every recording and the music that can't be read. */
export const offlineRecordings = (p: Project): Recording[] => soundRows(p).flatMap((c) => c.recordings).filter((r) => r.offline);

/** The folder's own name: of the one picked, or of the one the picked files are in. */
export function pickedFolder(paths: string[], wanted: LocateLeft[]): string {
  const path = (paths[0] ?? "").replace(/\/+$/, "");
  // a file was picked: its ending is one of footage or sound, or it carries a missing file's own ending
  const ending = /\.[^./]+$/.exec(path)?.[0].toLowerCase();
  const isFile = !!ending && (FILE.test(path) || wanted.some((w) => w.file.toLowerCase().endsWith(ending)));
  return baseName(isFile ? path.slice(0, path.lastIndexOf("/")) : path) || "/";
}
const FILE = /\.(mp4|mov|m4v|mxf|mts|avi|mkv|360|lrv|insv|wav|bwf|aiff?|flac|mp3|m4a|aac|ogg|opus|caf)$/i;

function refusal(l: LocateLeft): string | null {
  switch (l.why) {
    case "different": {
      const a = l.length_s == null ? null : lengthLabel(l.length_s);
      const b = l.was_s == null ? null : lengthLabel(l.was_s);
      return a && b && a !== b ? `That's a different recording: ${a}, not ${b}.` : "That's a different recording.";
    }
    case "two_fit":
      return `Two files there could be ${l.file}. Choose the file itself.`;
    case "in_use":
      return `That file is already ${l.by == null ? "the music" : l.by}'s.`;
    case "beside":
      return `Put ${l.file} in the folder of the camera's other file.`;
    default:
      return null;
  }
}

export interface LocateSaid {
  toast: string | null;
  /** The line that stays; `refused`: there was a file, and it isn't the one. */
  line: { text: string; refused: boolean } | null;
}

/** What to say about what was found, and about what wasn't. */
export function locateSaid(a: Pick<LocateAnswer, "found" | "left">, paths: string[]): LocateSaid {
  const found = a.found.length;
  const all = found + a.left.length;
  const no = a.left.map(refusal).find((t) => t !== null);
  const line = no ? { text: no, refused: true } : null;
  if (!all) return { toast: null, line: null };
  if (found === all) return { toast: found === 1 ? `Found ${baseName(a.found[0].was)}` : `Found ${found} files`, line: null };
  if (found) return { toast: `Found ${found} of ${all} files`, line };
  return { toast: null, line: line ?? { text: `${all === 1 ? "It isn't" : "None of them are"} in ${pickedFolder(paths, a.left)}.`, refused: false } };
}
