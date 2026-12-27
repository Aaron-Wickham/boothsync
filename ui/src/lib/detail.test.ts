import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DETAIL, viewOf, WHOLE } from "./detail";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const rect = (el: Element, x: number, y: number, width: number, height: number) => (el.getBoundingClientRect = () => ({ x, y, width, height }) as DOMRect);

describe("Detail", () => {
  it("has the export's numbers", () => {
    const engine = read("../../../engine/src/boothsync/detail.py");
    for (const [name, value] of Object.entries(DETAIL)) expect([name, Number(new RegExp(`^${name} = ([\\d.]+)`, "m").exec(engine)?.[1])]).toEqual([name, value]);
  });

  it("knows where a zoomed picture is in its frame", () => {
    document.body.innerHTML = '<div class="tile-box"><canvas width="1600" height="900"></canvas></div>';
    const canvas = document.querySelector("canvas")!;
    expect(viewOf(canvas)).toEqual(WHOLE); // not laid out
    rect(document.querySelector(".tile-box")!, 100, 50, 800, 450);
    rect(canvas, -300, -175, 1600, 900); // zoomed to twice the size, about the middle
    expect(viewOf(canvas)).toEqual({ x: -0.5, y: -0.5, w: 2, h: 2 });
    canvas.style.objectFit = "contain";
    rect(canvas, 100, 50, 800, 450);
    Object.assign(canvas, { width: 1200, height: 900 }); // a 4:3 picture between two bars
    expect(viewOf(canvas)).toEqual({ x: 0.125, y: 0, w: 0.75, h: 1 });
  });
});
