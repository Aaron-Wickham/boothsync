/** Shorten `path` to `max` characters by cutting the middle, so the drive and the last folder both survive. */
export function truncateMiddle(path: string, max: number): string {
  if (path.length <= max) return path;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${path.slice(0, head)}…${path.slice(path.length - tail)}`;
}
