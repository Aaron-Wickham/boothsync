import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SideSlot } from "./Workspace";

/** A 1000 px wide screen with the panel on the right; the panel's title is the handle. */
function setup(onMove = vi.fn()) {
  const screenRef = createRef<HTMLDivElement>();
  const utils = render(
    <div ref={screenRef}>
      <SideSlot name="Cuts" side="right" width={320} onCollapse={() => {}} onMove={onMove} screenRef={screenRef}>
        <section>
          <div className="panel-head">
            <h2>Cuts</h2>
            <button type="button">Menu</button>
          </div>
        </section>
      </SideSlot>
    </div>,
  );
  screenRef.current!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const slot = utils.container.querySelector<HTMLElement>(".ws-side-slot")!;
  const title = screen.getByRole("heading", { name: "Cuts" });
  const press = (x: number, y: number, target: Element = title) => fireEvent.pointerDown(target, { button: 0, clientX: x, clientY: y, pointerId: 1 });
  const moveTo = (x: number, y: number) => fireEvent.pointerMove(slot, { clientX: x, clientY: y, pointerId: 1 });
  const release = (x: number, y: number) => fireEvent.pointerUp(slot, { clientX: x, clientY: y, pointerId: 1 });
  const zones = () => [...document.querySelectorAll(".ws-zone")].map((z) => `${z.textContent}${z.classList.contains("on") ? " (on)" : ""}`);
  return { onMove, slot, press, moveTo, release, zones };
}

afterEach(() => document.body.classList.remove("ws-moving"));

describe("SideSlot: pick the panel up by its title and drop it on a side", () => {
  it("another app coming to the front puts the panel back, and the pointer's return moves nothing", () => {
    const t = setup();
    t.press(900, 20);
    t.moveTo(100, 40);
    expect(t.zones()).toHaveLength(2);
    fireEvent.blur(window);
    expect(t.zones()).toEqual([]);
    expect(document.body).not.toHaveClass("ws-moving");
    t.release(100, 40);
    expect(t.onMove).not.toHaveBeenCalled();
  });

  it("a small wobble is a click, not a move: no zones, nothing changes", () => {
    const t = setup();
    t.press(900, 20);
    t.moveTo(903, 22);
    expect(t.zones()).toEqual([]);
    t.release(903, 22);
    expect(t.onMove).not.toHaveBeenCalled();
  });

  it("holds the pointer from the first press, so a quick pull off the panel still moves it", () => {
    const t = setup();
    t.slot.setPointerCapture = vi.fn();
    t.press(900, 20);
    expect(t.slot.setPointerCapture).toHaveBeenCalledWith(1);
  });

  it("past 6 px in any direction both zones show, the nearer one lit, named for what a drop does", () => {
    const t = setup();
    t.press(900, 20);
    t.moveTo(900, 40); // straight down counts too
    expect(t.zones()).toEqual(["Left", "Stays here (on)"]);
    expect(document.body).toHaveClass("ws-moving");
    t.moveTo(300, 200);
    expect(t.zones()).toEqual(["Left (on)", "Stays here"]);
  });

  it("dropping on the other half moves it; dropping on its own half leaves it", () => {
    const t = setup();
    t.press(900, 20);
    t.moveTo(300, 200);
    t.release(300, 200);
    expect(t.onMove).toHaveBeenCalledWith("left");
    expect(t.zones()).toEqual([]);
    expect(document.body).not.toHaveClass("ws-moving");

    t.press(900, 20);
    t.moveTo(700, 200);
    t.release(700, 200);
    expect(t.onMove).toHaveBeenCalledTimes(1);
  });

  it("Escape puts it back without moving", () => {
    const t = setup();
    t.press(900, 20);
    t.moveTo(300, 200);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(t.zones()).toEqual([]);
    t.release(300, 200);
    expect(t.onMove).not.toHaveBeenCalled();
  });

  it("a press on a button in the title never starts a move", () => {
    const t = setup();
    t.press(900, 20, screen.getByRole("button", { name: "Menu" }));
    t.moveTo(300, 200);
    expect(t.zones()).toEqual([]);
  });
});
