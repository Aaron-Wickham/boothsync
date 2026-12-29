import type { Camera, Project, Recording } from "../api/types";
import { toMaster } from "./syncMap";

export interface RecordingLabel {
  /** File stem of the first file, "+n" for extra chapters: "GX010024 +1". */
  name: string;
  /** Only when another recording of the same camera has the same stem: the folders that tell them apart, else "2nd". */
  suffix: string | null;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const stemOf = (rec: Recording) => baseName((rec.files[0] ?? rec.id).replace(/\\/g, "/")).replace(/\.[^.]+$/, "");
/** Parent folders of the first file, nearest first. */
const foldersOf = (rec: Recording): string[] => (rec.files[0] ?? "").replace(/\\/g, "/").split("/").slice(0, -1).filter(Boolean).reverse();

const ENDINGS = ["th", "st", "nd", "rd"];
/** "1st", "11th", "21st": the place of index `i`. */
const ordinal = (i: number) => {
  const n = i + 1;
  return `${n}${(Math.floor(n / 10) % 10 !== 1 && ENDINGS[n % 10]) || "th"}`;
};

function disambiguate(rec: Recording, group: Recording[], project?: Project): string {
  const chains = group.map(foldersOf);
  const deepest = Math.max(...chains.map((c) => c.length));
  for (let k = 1; k <= deepest; k++) {
    const labels = chains.map((c) => c.slice(0, k).reverse().join("/"));
    if (labels.every((l) => l && labels.filter((x) => x === l).length === 1)) return labels[group.indexOf(rec)];
  }
  // Identical paths (or no folders): a stable ordinal by clock start, then id.
  const start = (r: Recording) => {
    const s = project?.sync[r.id];
    return s ? toMaster(s, 0) : Number.POSITIVE_INFINITY;
  };
  const sorted = [...group].sort((a, b) => start(a) - start(b) || a.id.localeCompare(b.id));
  return ordinal(sorted.indexOf(rec));
}

/**
 * What to call a recording on screen. Two cameras may both hold GX010024.MP4, so a name is only
 * ever shown beside its camera; within one camera folders (or an ordinal) tell repeats apart.
 */
export function recordingLabel(rec: Recording, camera: Camera, project?: Project): RecordingLabel {
  const stem = stemOf(rec);
  const group = camera.recordings.filter((o) => stemOf(o).toLowerCase() === stem.toLowerCase());
  const name = rec.files.length > 1 ? `${stem} +${rec.files.length - 1}` : stem;
  if (group.length < 2 || !group.includes(rec)) return { name, suffix: null };
  return { name, suffix: disambiguate(rec, group, project) };
}

/** "GX010024 · Card A" as one string, for labels and titles. */
export const labelText = (l: RecordingLabel): string => (l.suffix ? `${l.name} · ${l.suffix}` : l.name);

/** Like `labelText` without the chapter count: where a recording is named in a sentence. */
export const stemText = (l: RecordingLabel): string => {
  const name = l.name.replace(/ \+\d+$/, "");
  return l.suffix ? `${name} (${l.suffix})` : name;
};
