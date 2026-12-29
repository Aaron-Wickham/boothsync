/** The setup of a test that has a page (jsdom): setup.ts brings it in, and leaves it out of a node one. */
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach, expect } from "vitest";

// React says what is wrong with a component in the console and goes on: a key used twice, a
// tag inside one that can't hold it, a value React can't write. In a test that is a failure. So is an update no test
// waited for ("not wrapped in act"): the test ended, or looked, before the screen was done. Wait for what it shows.
const REACT = /same key|unique "key"|validateDOMNesting|cannot be a (?:child|descendant)|React does not recognize|Received `|uncontrolled|Cannot update a component|change in the order of Hooks|Maximum update depth|Invalid (?:DOM property|hook call)|unmounted component|\bact\(/;
const warned: string[] = [];
const say = console.error;
console.error = (...args: unknown[]) => {
  // React fills its %s itself (the component's name): so does this, or the name is lost past the cut below
  const rest = args.slice(1);
  const text = [String(args[0]).replace(/%s/g, () => String(rest.shift() ?? "")), ...rest.map(String)].join(" ");
  if (REACT.test(text)) warned.push(text.slice(0, 400));
  say(...args);
};
beforeEach(() => void (warned.length = 0));
afterEach(() => {
  cleanup(); // first: what a failing test drew must not be there for the next
  expect(warned.splice(0), "React warned").toEqual([]);
});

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

// A press made up by a test is not a pointer jsdom knows: since 31.1 it has pointer capture, and refuses to capture one
// ("No active pointer with the given id"). A real press always is one, so capturing does nothing here.
Element.prototype.setPointerCapture = function setPointerCapture() {};
Element.prototype.releasePointerCapture = function releasePointerCapture() {};
Element.prototype.hasPointerCapture = () => false;

// No engine runs under test. A request nothing in the test answers fails, as it always did, but at once: sent for real
// it failed whenever the machine got to it, often after the test had looked, and drew "Couldn't load" outside act.
globalThis.fetch = (url) => Promise.reject(new TypeError(`No engine under test: ${url instanceof Request ? url.url : url}`));
