// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { chapterAt, chaptersOf, OriginalPlayer, playsOriginal, recordingTime } from "./originalPlayer";

const media = (duration_s: number, video_codec: string | null = "hevc") => ({ duration_s, video_codec });
const rec = (over: object = {}) => ({ files: ["a", "b", "c"], media: [media(100), media(100), media(40)], offline: false, ...over }) as never;
const fake = () => {
  const v = { src: "", currentTime: 0, playbackRate: 1, paused: true, seeking: false, readyState: 1, dataset: {} as DOMStringMap, play: vi.fn(), pause: vi.fn() };
  v.play.mockImplementation(() => ((v.paused = false), Promise.resolve()));
  v.pause.mockImplementation(() => (v.paused = true));
  return v;
};
function player() {
  const els = [fake(), fake()];
  const shown = vi.fn();
  return { els, shown, p: new OriginalPlayer(chaptersOf(rec(), (n) => `/${n}`), els as never, shown) };
}

describe("playing the original files", () => {
  it("only where every file is here and can be decoded", () => {
    expect(playsOriginal(rec())).toBe(true);
    expect(playsOriginal(rec({ offline: true }))).toBe(false);
    expect(playsOriginal(rec({ media: [media(1), media(1), media(1, "prores")] }))).toBe(false);
    expect(playsOriginal(rec({ media: [media(1)] }))).toBe(false);
  });

  it("finds the chapter under a recording time", () => {
    const c = chaptersOf(rec(), String);
    expect([0, 99.9, 100, 239, 500].map((t) => chapterAt(c, t))).toEqual([0, 0, 1, 2, 2]);
  });

  it("is one video on recording time", () => {
    const { els, shown, p } = player();
    p.currentTime = 150;
    expect(shown).toHaveBeenLastCalledWith(1);
    expect([els[1].src, els[1].currentTime, p.currentTime]).toEqual(["/1", 50, 150]);
    expect([recordingTime(els[1] as never), recordingTime(els[1] as never, 50.5), recordingTime({ ...els[1], dataset: {} } as never)]).toEqual([150, 150.5, 50]);
    p.play();
    p.currentTime = 210;
    expect([els[0].src, els[0].currentTime, els[0].paused, els[1].paused]).toEqual(["/2", 10, false, true]);
  });

  it("has the next chapter ready, and carries on into it", () => {
    const { els, p } = player();
    p.currentTime = 1;
    p.playbackRate = 1.02;
    p.play();
    const at = els.findIndex((e) => e.src === "/0") as 0 | 1;
    const next = (1 - at) as 0 | 1;
    p.moved(at);
    expect(els[next].src).toBe("");
    els[at].currentTime = 95;
    p.moved(at);
    expect([els[next].src, els[next].paused]).toEqual(["/1", true]);
    els[at].currentTime = 100;
    p.ended(at);
    expect([els[next].paused, els[next].playbackRate, p.currentTime, p.paused]).toEqual([false, 1.02, 100, false]);
  });

  it("answers the time asked for until the file can be read, so it isn't asked for again each frame", () => {
    const { els, p } = player();
    els[1].readyState = 0;
    p.currentTime = 30;
    els[1].currentTime = 0;
    expect([p.currentTime, p.seeking]).toEqual([30, true]);
    els[1].currentTime = 30;
    p.metadata(1);
    expect([p.currentTime, p.seeking]).toEqual([30, false]);
  });
});
