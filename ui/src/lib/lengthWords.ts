/** "1 h 8 min": how long something is, in whole minutes. */
export function lengthWords(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(min / 60);
  return h ? [`${h} h`, min % 60 ? `${min % 60} min` : ""].filter(Boolean).join(" ") : `${min} min`;
}
