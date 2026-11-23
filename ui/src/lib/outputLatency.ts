/**
 * Output latency (audit U27): sound handed to the output is heard a little later. Built-in speakers:
 * about 10 ms. Bluetooth headphones: 150 to 250 ms. If the clock's time is the time of what was handed
 * over, a picture put on that frame is ahead of the sound by that much, and someone judging a sync by
 * eye and ear could nudge a correct sync wrong.
 *
 * Whether the clock is ahead depends on what the clock is:
 *
 * - A media element playing straight to the output (the timeline's master <audio>). Its `currentTime`
 *   follows the browser's audio clock, which Chromium (the desktop app) and WebKit already hold back by
 *   the delay the output device reports: `currentTime` is what is heard. Nothing is exposed for an
 *   element, and nothing needs taking off. Taking a Web Audio reading off as well would put the
 *   picture late by the whole latency. So: no source for a plain element (`MasterClock`'s default).
 *
 * - Sound played through Web Audio (an AudioContext: a media element routed into one, or buffers
 *   scheduled on it). The context's `currentTime` is the time of what it hands over; what is heard is
 *   `baseLatency + outputLatency` behind it, and the browser exposes both. `contextLatency(ctx)` is the
 *   source for such a clock: `new MasterClock(audio, { latency: () => contextLatency(ctx) })`.
 *
 * The device's own report can be wrong (some Bluetooth devices report less than they delay). Only a
 * measurement on the device settles that; this module doesn't guess.
 */

/** What `contextLatency` reads (an AudioContext; a plain object in tests). */
export interface LatencySource {
  baseLatency?: number;
  outputLatency?: number;
}

const usable = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * Seconds between an AudioContext handing a sample over and it being heard: its processing latency
 * plus the output device's, where the browser exposes them (0 for a part it doesn't; `outputLatency`
 * reads 0 until the context is running).
 */
export function contextLatency(ctx: LatencySource | null | undefined): number {
  if (!ctx) return 0;
  return usable(ctx.baseLatency) + usable(ctx.outputLatency);
}
