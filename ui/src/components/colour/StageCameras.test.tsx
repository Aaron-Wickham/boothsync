import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayheadStore } from "../../lib/playhead";
import type { CoverageBlock } from "../../lib/timeline";
import { cam } from "../../test/fixtures";
import { StageCameras, type StageCamera } from "./Stage";

/** the column, px, and how tall a tile is in the two tiers with a name (a longer name wraps) */
let column = { w: 140, h: 380 };
const tileH = (tier: string, name: string) => 100 + 18 * Math.ceil(name.length / 16) + (tier === "full" ? 18 : 0);
let resized: (() => void)[] = [];

const block = (over: Partial<CoverageBlock> = {}) => ({ recId: "r", start: 0, end: 100, hasProxy: true, original: false, ...over }) as CoverageBlock;
const many = (n: number, over: (i: number) => Partial<StageCamera> = () => ({})): StageCamera[] =>
  Array.from({ length: n }, (_, i) => ({ camera: cam(`GOPRO ${i + 1}`, [], `c${i + 1}`), n: i + 1, color: "red", reuse: i > 5, colour: { camera_id: `c${i + 1}`, name: "GP-Log" } as StageCamera["colour"], blocks: [block()], ...over(i) }));
let playhead: PlayheadStore;
const tree = (cameras: StageCamera[], on = "c1") => <StageCameras cameras={cameras} playhead={playhead} airAt={() => on} onPick={() => {}} />;
const group = () => screen.getByRole("group", { name: "Cameras" });
const tiles = () => screen.getAllByRole("button");
const resize = (w: number, h: number) => {
  column = { w, h };
  act(() => resized.forEach((fn) => fn()));
};

beforeEach(() => {
  column = { w: 140, h: 380 };
  resized = [];
  playhead = new PlayheadStore();
  vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { resized.push(fn); } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => column.w);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("stage-cam")) return 24;
    if (!this.classList.contains("measure")) return column.h;
    const names = [...this.querySelectorAll(".stage-cam-name > span:last-child")].map((x) => x.textContent!);
    return names.reduce((sum, name) => sum + tileH(this.dataset.tier!, name) + 8, -4);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("every camera beside the picture on Color", () => {
  it("shows as much on each as lets all of them fit", () => {
    const { rerender } = render(tree(many(1)));
    expect(group()).toHaveAttribute("data-tier", "full");
    rerender(tree(many(3)));
    expect(group()).toHaveAttribute("data-tier", "named");
    rerender(tree(many(12)));
    expect(group()).toHaveAttribute("data-tier", "compact");
    expect(group().style.getPropertyValue("--cols")).toBe("2");
    expect(tiles()).toHaveLength(12);
    expect(document.querySelectorAll(".measure")).toHaveLength(0);
  });

  it("a name that needs many lines: pictures alone, never a camera pushed off", () => {
    render(tree(many(3, (i) => (i ? {} : { camera: cam("x".repeat(120), [], "c1") }))));
    expect(group()).toHaveAttribute("data-tier", "compact");
  });

  it("follows the picture's divider, both ways", () => {
    render(tree(many(3)));
    resize(196, 570);
    expect(group()).toHaveAttribute("data-tier", "full");
    resize(140, 200);
    expect(group()).toHaveAttribute("data-tier", "compact");
    resize(140, 380);
    expect(group()).toHaveAttribute("data-tier", "named");
  });

  it("each says its number, name and how it was filmed, whatever its tile shows", () => {
    const { rerender } = render(tree(many(1)));
    const same = () => {
      expect(tiles()[0]).toHaveAccessibleName("1 GOPRO 1 GP-Log");
      expect(tiles()[0]).toHaveAttribute("title", "Grade GOPRO 1 (1) · GP-Log");
    };
    same();
    rerender(tree(many(12)));
    same();
  });

  it("no picture at this moment: the tile stays and its tooltip says so", () => {
    const none = [[], [block({ end: 5 })], [block({ hasProxy: false })], [block({ hasProxy: false, original: true })]];
    render(tree(many(4, (i) => ({ blocks: none[i] }))));
    const said = () => tiles().map((t) => t.title.endsWith(" · no picture here"));
    expect(said()).toEqual([true, false, true, false]);
    expect(tiles().map((t) => t.textContent!.includes("No picture"))).toEqual(said()); // and on the tile itself
    act(() => playhead.set(50));
    expect(said()).toEqual([true, true, true, false]);
  });

  it("more than can fit: says how many are below, and brings the one picked into sight", () => {
    column = { w: 140, h: 140 };
    const seen: string[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.getAttribute("aria-label")!); };
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(117);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return Math.floor([...this.parentElement!.children].indexOf(this) / 3) * 28;
    });
    try {
      const { rerender } = render(tree(many(16)));
      expect(group()).toHaveAttribute("data-tier", "overflow");
      expect(screen.getByRole("status")).toHaveTextContent("4 more below");
      rerender(tree(many(16), "c16"));
      expect(seen.at(-1)).toBe("16 GOPRO 16 GP-Log");
      const list = document.querySelector(".stage-cam-list")!;
      list.scrollTop = 60;
      fireEvent.scroll(list);
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      rerender(tree(many(3)));
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  it("a small tile says No picture under its camera's number, never across it", () => {
    const file = "../../styles/colour.css"; // not in the call: vite would make it a web address
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(css).toMatch(/:is\(\[data-tier="compact"\], \[data-tier="overflow"\]\) \.stage-cam-none \{ place-items: end center;/);
    expect(css).toMatch(/@container \(max-height: 43px\) \{ \.stage-cam-none \{ display: none; \} \}/); // 24px of number, 18 of words
  });
});
