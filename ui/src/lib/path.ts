/** Shorten `path` to `max` characters by cutting the middle, so the drive and the last folder both survive. */
export function truncateMiddle(path: string, max: number): string {
  if (path.length <= max) return path;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${path.slice(0, head)}…${path.slice(path.length - tail)}`;
}

/**
 * Clean up a pasted path: surrounding quotes, shell escapes (`\ `, `\#`) and `file://` URLs
 * (what Terminal and a Finder drag produce) become the plain path.
 */
export function normalizePath(raw: string): string {
  let p = raw.trim();
  const q = p[0];
  if ((q === "'" || q === '"') && p.length > 1 && p.endsWith(q)) p = p.slice(1, -1);
  if (/^file:\/\//i.test(p)) {
    try {
      return decodeURIComponent(new URL(p).pathname);
    } catch {
      return p.replace(/^file:\/\//i, "");
    }
  }
  return p.replace(/\\([\s\S])/g, "$1");
}

const UNSAFE = /[/\\:*?"<>|\x00-\x1f\x7f]/g;
/** The longest name a project, a camera or a room sound can be given (engine: `rename_project`, `RoomPatch`, `store.folder_name`). */
export const NAME_LIMIT = 120;
const stripSpaceDots = (s: string) => s.replace(/^[ .]+|[ .]+$/g, "");

/** A project name as the engine names its folder (engine `store.folder_name`): path and
 * Finder-unsafe characters become "-", surrounding spaces and dots go. */
export function projectFolderName(name: string): string {
  return stripSpaceDots(stripSpaceDots(name.trim().replace(UNSAFE, "-")).slice(0, NAME_LIMIT));
}

/** The folder the engine creates for a new project `name` inside `location`; null without a usable name. */
export function projectFolder(location: string, name: string): string | null {
  const base = projectFolderName(name);
  if (!base) return null;
  return `${location.replace(/\/+$/, "")}/${base}`;
}

/** /Users/me/… → ~/… */
export const homeShort = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
/** The last part of a folder path: a set or event folder's name becomes the project's. */
export const folderBase = (p: string) => p.replace(/\/+$/, "").split("/").pop()?.slice(0, NAME_LIMIT) ?? "";
