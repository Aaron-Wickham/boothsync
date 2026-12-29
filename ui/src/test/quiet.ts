import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * For "nothing was sent": lets everything a key or a press sets off without a timer happen (its handler, the queue of
 * promises behind it, the render after), so a request it makes has been made. Not a wait: it takes no time.
 * Also for a test whose last check comes before an answer has been drawn: it ends with nothing still on its way.
 */
export const quiet = () =>
  act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });

/**
 * The timers become the test's own, for `pass`. They still move with the clock, so findBy and waitFor work.
 * Put them back with `vi.useRealTimers()`.
 */
export const holdTimers = () => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });

/**
 * `ms` go by at once, drawn as they go (an act draws only as it ends, so one for the whole of it would show the page
 * late to a timer inside it): for what waits by the clock, never a sleep a busy Mac can outrun.
 */
export async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 20) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(20, left))));
}
