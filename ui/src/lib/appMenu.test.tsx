import { act, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY_ACTIONS, pressKey, useMenuHandler, useMenuState } from "./appMenu";
import { screenOf, useAppMenu } from "./useAppMenu";

let menuCb: ((id: string, arg?: string) => void) | null = null;
const setMenuState = vi.fn();
function app() {
  window.multicut = {
    isApp: true, version: async () => "0.1.0", pick: vi.fn(), pathForFile: () => "", notify: vi.fn(), setMenuState,
    onMenu: (cb) => {
      menuCb = cb;
      return () => (menuCb = null);
    },
  };
}
afterEach(() => {
  delete window.multicut;
  menuCb = null;
  setMenuState.mockReset();
});

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function Frame({ withUndo }: { withUndo?: () => void }) {
  const { pathname } = useLocation();
  useAppMenu({ projectId: "p1", project: null, pathname, tour: { label: "Show the Drops tour", start: tourStart } });
  useMenuHandler("edit.undo", withUndo ?? null);
  useMenuState("timeline", { undoLabel: "Move Drop 2", hasEdit: true });
  return <Where />;
}
const tourStart = vi.fn();
const mount = (path = "/p/p1/drops", withUndo?: () => void) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={<Frame withUndo={withUndo} />} />
      </Routes>
    </MemoryRouter>,
  );

describe("the desktop menu bar, page side", () => {
  it("knows the screen from the path", () => {
    expect(screenOf("/p/x/drops")).toBe("drops");
    expect(screenOf("/p/x/clips/c1")).toBe("clips");
    expect(screenOf("/")).toBe("home");
    expect(screenOf("/settings")).toBe("settings");
  });

  it("reports what is open, merged from each screen, for the menu to grey out and name Undo", async () => {
    app();
    mount();
    await act(() => new Promise((r) => setTimeout(r, 80)));
    expect(setMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p1", screen: "drops", undoLabel: "Move Drop 2", hasEdit: true, tour: "Show the Drops tour" }));
  });

  it("a key action presses the key the screens answer; a screen's own action wins; steps navigate", async () => {
    app();
    const undo = vi.fn();
    const { getByTestId } = mount("/p/p1/drops", undo);
    const keys: string[] = [];
    const on = (e: KeyboardEvent) => keys.push(`${e.shiftKey ? "⇧" : ""}${e.altKey ? "⌥" : ""}${e.code}`);
    window.addEventListener("keydown", on);
    act(() => menuCb!("go.nextDrop"));
    act(() => menuCb!("go.prevMaybe"));
    act(() => menuCb!("tl.lock"));
    expect(keys).toEqual(["BracketRight", "⌥BracketLeft", "⇧KeyL"]);
    act(() => menuCb!("edit.undo"));
    expect(undo).toHaveBeenCalledTimes(1);
    act(() => menuCb!("go.step", "cuts"));
    expect(getByTestId("where")).toHaveTextContent("/p/p1/cuts");
    act(() => menuCb!("help.tour"));
    expect(tourStart).toHaveBeenCalled();
    window.removeEventListener("keydown", on);
  });

  it("a menu choice leaves a text field first: it isn't typing", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    pressKey(KEY_ACTIONS["tl.addDrop"].key);
    expect(document.activeElement).not.toBe(input);
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ code: "KeyD" }));
    window.removeEventListener("keydown", seen);
    input.remove();
  });

  it("in a browser it does nothing", () => {
    mount();
    expect(menuCb).toBeNull();
  });
});
