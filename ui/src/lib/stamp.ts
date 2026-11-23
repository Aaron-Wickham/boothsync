/**
 * The order of the undo steps. Every hook's history (the song map's, the edit's, the clip bank's, the
 * export settings', the framing's) stamps a step with `nextStamp()`; the screen merges them by that
 * number (lib/history.ts). A counter, not the clock: two changes in the same millisecond still have an
 * order, and a clock that steps back (sleep, a time sync) can't put an old step on top.
 */
let last = 0;

/** A number greater than every one handed out before. */
export function nextStamp(): number {
  return ++last;
}
