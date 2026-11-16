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
