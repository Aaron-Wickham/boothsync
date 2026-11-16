import type { Camera, Project, Recording } from "../api/types";

export interface RecordingLabel {
  /** File stem of the first file, "+n" for extra chapters: "GX010024 +1". */
  name: string;
  /** Parent folder, only when another recording of the same camera has the same stem. */
  suffix: string | null;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const stemOf = (rec: Recording) => baseName(rec.files[0] ?? rec.id).replace(/\.[^.]+$/, "");
const folderOf = (rec: Recording) => {
  const dir = (rec.files[0] ?? "").slice(0, Math.max(0, (rec.files[0] ?? "").lastIndexOf("/")));
  return dir.slice(dir.lastIndexOf("/") + 1);
};

/**
 * What to call a recording on screen. Two cameras may both hold GX010024.MP4, so a name is only
 * ever shown beside its camera; within one camera the folder tells repeats apart.
 */
export function recordingLabel(rec: Recording, camera: Camera, _project?: Project): RecordingLabel {
  const stem = stemOf(rec);
  const repeats = camera.recordings.some((o) => o.id !== rec.id && stemOf(o) === stem);
  const suffix = repeats ? folderOf(rec) || null : null;
  return { name: rec.files.length > 1 ? `${stem} +${rec.files.length - 1}` : stem, suffix };
}

/** "GX010024 · Card A" as one string, for labels and titles. */
export const labelText = (l: RecordingLabel): string => (l.suffix ? `${l.name} · ${l.suffix}` : l.name);

/** Like `labelText` without the chapter count: where a recording is named in a sentence. */
export const stemText = (l: RecordingLabel): string => labelText({ ...l, name: l.name.replace(/ \+\d+$/, "") });
