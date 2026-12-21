import { act, render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUTTON_FALLBACKS, KEY_ACTIONS, SCREEN_ACTIONS, pressKey, runScreenAction, useMenuHandler, useMenuState } from "./appMenu";
import { screenOf, useAppMenu } from "./useAppMenu";

let menuCb: ((id: string, arg?: string) => void) | null = null;
const setMenuState = vi.fn();
function app() {
  window.boothsync = {
    isApp: true, version: async () => "0.1.0", pick: vi.fn(), pathForFile: () => "", notify: vi.fn(), setMenuState,
    onMenu: (cb) => {
      menuCb = cb;
      return () => (menuCb = null);
    },
  };
}
afterEach(() => {
  delete window.boothsync;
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

describe("menu actions a screen does itself (U13)", () => {
  function Owner({ run }: { run: () => void }) {
    useMenuHandler(SCREEN_ACTIONS.rerollAll, run);
    return <button onClick={() => clicked()}>Re-roll all</button>;
  }
  const clicked = vi.fn();
  afterEach(() => {
    clicked.mockReset();
    vi.useRealTimers();
  });

  it("the screen's registered handler runs, not a button found by its words", () => {
    app();
    const run = vi.fn();
    render(<Owner run={run} />);
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(clicked).not.toHaveBeenCalled();
  });

  it("with no handler yet, the fallback presses the button with that label; a disabled one or none is not pressed", () => {
    app();
    const view = render(<button onClick={() => clicked()}>↻ Re-roll all</button>);
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    view.rerender(<button disabled onClick={() => clicked()}>Re-roll all</button>);
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(false);
    view.unmount();
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("Re-roll All from the menu goes to Cuts, then runs the action once that step has registered it", async () => {
    app();
    vi.useFakeTimers();
    const run = vi.fn();
    function Late() {
      const { pathname } = useLocation();
      return pathname.endsWith("/cuts") ? <Owner run={run} /> : null;
    }
    const view = render(
      <MemoryRouter initialEntries={["/p/p1/drops"]}>
        <Routes>
          <Route path="*" element={<><Frame /><Late /></>} />
        </Routes>
      </MemoryRouter>,
    );
    act(() => menuCb!("tl.rerollAll"));
    expect(view.getByTestId("where")).toHaveTextContent("/p/p1/cuts");
    expect(run).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(500));
    expect(run).toHaveBeenCalledTimes(1);
    expect(clicked).not.toHaveBeenCalled();
  });

  it("every fallback's label is still the text of a button in the file that draws it", async () => {
    // a renamed button fails here, instead of its menu item quietly doing nothing
    const fs = await import("node:fs");
    const entries = Object.entries(BUTTON_FALLBACKS);
    expect(entries.length).toBeGreaterThan(0);
    for (const [id, fb] of entries) {
      const path = `../${fb!.source}`; // a variable: Vite rewrites `new URL("literal", import.meta.url)` as an asset
      const src = fs.readFileSync(new URL(path, import.meta.url), "utf8");
      // as JSX text (`> Label <`), a label="" prop, or a string
      const asText = new RegExp(`>[^<>{}A-Za-z]*${fb!.label}\\s*<|label="${fb!.label}"|["'\`]${fb!.label}["'\`]`);
      expect(asText.test(src), `${id}: no button reads "${fb!.label}" in ${fb!.source}`).toBe(true);
    }
  });

  it("the old words are gone from the menu code: nothing clicks a button by a label that isn't checked", async () => {
    const fs = await import("node:fs");
    const path = "./useAppMenu.ts";
    const src = fs.readFileSync(new URL(path, import.meta.url), "utf8");
    expect(src).not.toMatch(/clickButton\(/);
    expect(src).not.toMatch(/Watch every drop/);
  });
});
