/**
 * Telling our own echo from someone else's change (audit U3).
 *
 * The engine answers a change with the full new view, then announces `project_changed` to every
 * window, the one that made the change included. The event doesn't say who caused it, so a hook that
 * refetches on every `project_changed` asks again for what it was just handed. This gate lets a hook
 * skip exactly the events its own requests account for: one per request sent, and only while that
 * request is out or for a short while after it settled (the event and the answer race).
 *
 * It errs towards refetching: an event with no request to pair with always refetches, a failed
 * request gives its credit back, and credit left over after `windowMs` is dropped.
 */
export interface EchoGate {
  /** a change request is leaving */
  sent: () => void;
  /** it settled; `ok` false: the engine didn't take it, so no event is owed */
  settled: (ok: boolean) => void;
  /** `sent`, the request, then `settled` with how it went */
  track: <T>(run: () => Promise<T>) => Promise<T>;
  /** a `project_changed` arrived: true when it is the echo of one of our own requests (skip the refetch) */
  isOwn: () => boolean;
  reset: () => void;
}

export const ECHO_WINDOW_MS = 1500;

export function createEchoGate(windowMs = ECHO_WINDOW_MS, now: () => number = () => performance.now()): EchoGate {
  /** events our requests still account for */
  let owed = 0;
  /** requests not yet settled */
  let out = 0;
  /** owed credit is good until then once nothing is out */
  let until = 0;
  const gate: EchoGate = {
    track(run) {
      gate.sent();
      return run().then(
        (v) => {
          gate.settled(true);
          return v;
        },
        (e) => {
          gate.settled(false);
          throw e;
        },
      );
    },
    sent() {
      if (out === 0 && now() > until) owed = 0; // credit from an earlier burst has lapsed
      out++;
      owed++;
    },
    settled(ok) {
      out = Math.max(0, out - 1);
      if (!ok) owed = Math.max(0, owed - 1);
      until = now() + windowMs;
    },
    isOwn() {
      if (owed > 0 && (out > 0 || now() <= until)) {
        owed--;
        return true;
      }
      owed = 0;
      return false;
    },
    reset() {
      owed = 0;
      out = 0;
      until = 0;
    },
  };
  return gate;
}
