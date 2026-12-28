/** Words for a saved video: how big the file gets and how long it takes. */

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
