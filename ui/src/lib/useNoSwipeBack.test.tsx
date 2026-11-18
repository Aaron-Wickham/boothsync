import { render } from "@testing-library/react";
import { useNoSwipeBack } from "./useNoSwipeBack";

function Host() {
  useNoSwipeBack();
  return <div data-testid="plain">page</div>;
}

const wheel = (init: WheelEventInit) => {
  const e = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  document.querySelector("[data-testid=plain]")!.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("useNoSwipeBack", () => {
  it("drops a sideways swipe nothing can scroll, so it never turns into Back", () => {
    render(<Host />);
    expect(wheel({ deltaX: -40, deltaY: 2 })).toBe(true);
  });

  it("leaves vertical scrolling, pinch and modifier wheels alone", () => {
    render(<Host />);
    expect(wheel({ deltaX: 2, deltaY: 40 })).toBe(false);
    expect(wheel({ deltaX: -40, ctrlKey: true })).toBe(false);
    expect(wheel({ deltaX: -40, shiftKey: true })).toBe(false);
  });
});
