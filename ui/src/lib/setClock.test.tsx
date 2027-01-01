import { render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { tenths } from "./clipHandles";
import { clockWords } from "./editPanel";
import { clock } from "./musicWords";
import { setZero, shown, typed, zero } from "./setClock";
import { fmtRange, fmtShort, fmtTime } from "./songMap";
import { clock as lasts, clockAt } from "./exportPanel";
import { offsetText, startsText } from "./syncReview";
import { formatDuration } from "./timecode";
import { tickLabel, tickTimes } from "./timeline";
import { useSetClock } from "./useSetClock";

afterEach(() => setZero(0));

it("reads from where the set starts, with a minus before it", () => {
  setZero(300);
  expect([fmtShort(300), fmtShort(210), fmtShort(299.5), fmtShort(4200)]).toEqual(["0:00", "−1:30", "0:00", "1:05:00"]);
  expect([clockWords(360), clock(210), tenths(210.5), fmtTime(299.5)]).toEqual(["1:00", "−1:30", "−1:29.5", "−0:00.5"]);
  expect([clockAt(285), clockAt(515), lasts(300)]).toEqual(["−0:15", "3:35", "5:00"]);
  expect(fmtRange(290, 360)).toBe("−0:10.0 – 1:00.0");
  expect([startsText(300), startsText(280), offsetText(310)]).toEqual(["With the music", "20 s before the music".replace("20 s", "0:20"), "0:00:10.000"]);
});

it("leaves lengths alone", () => {
  setZero(300);
  expect(formatDuration(300)).toBe("5:00");
});

it("puts the ruler's ticks on round times of the set", () => {
  const ticks = tickTimes({ start: 0 - 247.3, end: 400 - 247.3 }, 60);
  expect(ticks.map(tickLabel)).toEqual(["−4:00", "−3:00", "−2:00", "−1:00", "0:00", "1:00", "2:00"]);
});

it("reads a typed time on the same clock", () => {
  setZero(300);
  expect(typed(60)).toBe(360);
  expect(shown(typed(60))).toBe(60);
});

it("goes back to 0 when the project is left", () => {
  const seen: number[] = [];
  function Shell({ s }: { s: number }) {
    useSetClock(s);
    seen.push(zero());
    return null;
  }
  const { rerender, unmount } = render(<Shell s={300} />);
  rerender(<Shell s={120} />);
  expect(seen).toEqual([300, 120]); // right from the first drawing on
  expect(zero()).toBe(120);
  unmount();
  expect(zero()).toBe(0);
});

it("a moment before the set starts reads 0:00, not −0:01", () => {
  setZero(300);
  expect([299.5, 298.9, 300, 210].map(fmtShort)).toEqual(["0:00", "−0:01", "0:00", "−1:30"]);
  setZero(0);
});
