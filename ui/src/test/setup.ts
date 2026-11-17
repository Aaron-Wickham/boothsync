import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => cleanup());

// findBy / waitFor wait up to 5 s (default 1 s): a busy machine (the engine suite running alongside)
// can take longer than 1 s to render the Timeline, which made screen tests fail now and then.
configure({ asyncUtilTimeout: 5000 });

// jsdom has no 2D canvas and logs "Not implemented" when asked; components draw nothing without one.
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];

// jsdom has no media playback and logs "Not implemented" for play/pause/load; the timeline's media
// logic lives in PlaybackController (tested with plain objects), so these are inert here.
HTMLMediaElement.prototype.play = function play() {
  return Promise.resolve();
};
HTMLMediaElement.prototype.pause = function pause() {};
HTMLMediaElement.prototype.load = function load() {};
