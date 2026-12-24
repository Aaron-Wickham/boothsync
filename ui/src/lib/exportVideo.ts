/** Words for the MP4's settings: its sizes, how big the file gets and how long it takes. */
import type { RenderSize } from "../api/types";

const heightLabel = (h: number) => (h === 2160 ? "4K" : `${h}p`);

/** The sizes to offer: the project's own first, then 1080p and 4K when they aren't it. A saved size always shows. */
export function sizeOptions(projectHeight: number, value: RenderSize): { value: RenderSize; label: string; title: string }[] {
  const own = { value: "project" as RenderSize, label: heightLabel(projectHeight), title: "The size of your project" };
  const others = (["1080", "2160"] as const)
    .filter((v) => Number(v) !== projectHeight || value === v)
    .map((v) => ({ value: v as RenderSize, label: heightLabel(Number(v)), title: v === "2160" ? "Sharpest on YouTube, from your original files" : "Smaller and quicker" }));
  // the project's size saved by its number: one option, not the same one twice
  return Number(value) === projectHeight ? others : [own, ...others];
}

/** "850 MB", "4.4 GB". */
export function fileSize(bytes: number): string {
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(gb < 10 ? 1 : 0)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** "1 min", "25 min", "1 h 10 min". */
export function saveTime(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(min / 60);
  return h ? `${h} h${min % 60 ? ` ${min % 60} min` : ""}` : `${min} min`;
}
