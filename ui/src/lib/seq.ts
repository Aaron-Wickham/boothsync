/**
 * A request counter: each read takes the next number and lands only if it is still the newest.
 * `supersede(seq)` makes every read asked so far stale (the project changed, the hook unmounted).
 * A function, so an effect's cleanup can call it without reading `seq.current` itself (which the
 * hooks lint rule rightly questions for refs that point at DOM nodes; this one is a number).
 */
export function supersede(seq: { current: number }): void {
  seq.current++;
}
