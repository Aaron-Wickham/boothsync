/**
 * The clock of the open project. An event's set plays a piece of the night with some spare minutes before it, so its
 * 0:00 isn't its music's first second. Times stay seconds of that music everywhere; only what is read or typed goes
 * through here. ProjectShell sets it; outside a set it is 0 and changes nothing.
 */
let at = 0;

export const setZero = (s: number): void => void (at = s);
export const zero = (): number => at;
/** seconds of the music, as the set's clock has them */
export const shown = (t: number): number => t - at;
/** a time typed on the set's clock, in seconds of the music */
export const typed = (t: number): number => t + at;
