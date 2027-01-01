import type { ProjectSummary } from "../api/types";
import type { DotKind } from "../ui/StatusDot";
import { lengthWords } from "./lengthWords";
import { truncateMiddle } from "./path";

/** What the Projects home says about a project, in the words every card uses. */
const PATH_CHARS = 44;

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "just now", "12 min ago", "3 h ago", "yesterday", "5 days ago", else the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(iso).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
}

export const lastTouched = (p: ProjectSummary) => p.home?.modified_at ?? p.created_at;
/** What a picture of a project is found by. */
export interface Pictured {
  id: string;
  home?: { thumb_key?: string | null } | null;
}

export const thumbUrl = (p: Pictured) => (p.home?.thumb_key ? `/api/projects/${p.id}/thumb?k=${p.home.thumb_key}` : null);

export const TONE_DOT: Record<string, DotKind> = { ok: "ok", review: "review", running: "running" };

/** The one line under a project's name: how long the set is, and when it was last edited. */
export const caption = (p: ProjectSummary) => [p.home?.duration_s ? lengthWords(p.home.duration_s) : null, `edited ${ago(lastTouched(p))}`].filter(Boolean).join(" · ");

/** The project's own folder can't be found (moved, renamed, its drive away): Locate… can point at it again. */
export const folderMissing = (p: ProjectSummary) => p.offline && !p.sync_summary;

/** The drive that holds what is missing: the footage's, not the project's own folder when that is here. */
export const connectText = (p: ProjectSummary) => `Connect the drive with ${truncateMiddle(p.offline_folder ?? p.folder, PATH_CHARS)}`;

export const facts = (p: ProjectSummary) => {
  const h = p.home;
  const out: string[] = [];
  if (h?.songs) out.push(plural(h.songs, "song"));
  if (h?.drops) out.push(plural(h.drops, "drop"));
  if (p.camera_count) out.push(plural(p.camera_count, "camera"));
  return out;
};
