import { useState } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUTTON_FALLBACKS, KEY_ACTIONS, SCREEN_ACTIONS, pressKey, runScreenAction, useMenuHandler, useMenuState } from "./appMenu";
import { api, ApiError } from "../api/client";
import { topLayerOpen, useLayer } from "../ui/layers";
import { ToastProvider } from "../ui/Toast";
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
    return <button onClick={() => clicked()}>Re-cut all</button>;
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
    const view = render(<button onClick={() => clicked()}>↻ Re-cut all</button>);
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    view.rerender(<button disabled onClick={() => clicked()}>Re-cut all</button>);
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(false);
    view.unmount();
    expect(runScreenAction(SCREEN_ACTIONS.rerollAll)).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("Re-cut All from the menu goes to Cuts, then runs the action once that step has registered it", async () => {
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

  it("cameras 1 to 9 are the screens' own keys; the ones after wait until Cuts can take them", async () => {
    app();
    vi.useFakeTimers();
    const put = vi.fn();
    const pressed: string[] = [];
    const on = (e: KeyboardEvent) => pressed.push(e.code);
    window.addEventListener("keydown", on);
    function Cuts({ ready }: { ready: boolean }) {
      useMenuHandler(SCREEN_ACTIONS.putCamera, ready ? put : null);
      return null;
    }
    const at = (ready: boolean) => <MemoryRouter initialEntries={["/p/p1/cuts"]}><Frame /><Cuts ready={ready} /></MemoryRouter>;
    const view = render(at(false));
    act(() => menuCb!("tl.camera9"));
    act(() => menuCb!("tl.camera10"));
    expect(pressed).toEqual(["Digit9"]);
    view.rerender(at(true)); // the cuts have loaded
    await act(async () => void vi.advanceTimersByTime(150));
    expect(put.mock.calls).toEqual([["10"]]);
    window.removeEventListener("keydown", on);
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

describe("the menu with something open on the page", () => {
  /** `slow`: ms before it is gone (a popover that fades out) */
  function Layer({ modal, slow = 0, onClose }: { modal?: boolean; slow?: number; onClose: () => void }) {
    const [open, setOpen] = useState(true);
    useLayer(open, () => { onClose(); if (slow) setTimeout(() => setOpen(false), slow); else setOpen(false); }, modal);
    return null;
  }
  const open = (modal: boolean, onClose: () => void, slow = 0) =>
    render(<MemoryRouter initialEntries={["/p/p1/drops"]}><Frame /><Layer modal={modal} slow={slow} onClose={onClose} /></MemoryRouter>);
  const press = async (id: string) => {
    const keys: string[] = [];
    const on = (e: KeyboardEvent) => keys.push(topLayerOpen() ? `${e.code} behind a layer` : e.code);
    window.addEventListener("keydown", on);
    await act(async () => menuCb!(id));
    for (let i = 0; i < 8; i++) await act(() => new Promise((r) => setTimeout(r, 25)));
    window.removeEventListener("keydown", on);
    return keys;
  };

  it("a popover or tour card closes and the choice is done", async () => {
    app();
    const closed = vi.fn();
    open(false, closed);
    expect(await press("go.nextDrop")).toEqual(["BracketRight"]);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("a popover that takes a moment to go: the choice waits for it, so the screen's keys take it", async () => {
    app();
    open(false, vi.fn(), 60);
    expect(await press("go.nextDrop")).toEqual(["BracketRight"]);
  });

  it("a dialog stays, nothing acts behind it, and the menu is told so it can grey the items", async () => {
    app();
    const closed = vi.fn();
    const v = open(true, closed);
    expect(await press("go.nextDrop")).toEqual([]);
    expect(closed).not.toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, 80)));
    expect(setMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ dialog: true }));
    v.unmount();
  });
});

describe("File menu actions that fail say so", () => {
  const choose = async (id: string) => {
    app();
    render(<ToastProvider><MemoryRouter initialEntries={["/p/p1/drops"]}><Frame /></MemoryRouter></ToastProvider>);
    await act(async () => { menuCb!(id); });
  };
  it("Add Track Files: the picker, or the adding", async () => {
    const pick = vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/t/a.wav"] } as never);
    const add = vi.spyOn(api, "addTrackFiles").mockRejectedValue(new ApiError(500, "http_500", ""));
    await choose("file.trackFiles");
    await waitFor(() => expect(document.body).toHaveTextContent("Couldn't add the track files. Try again."));
    pick.mockRejectedValue(new ApiError(500, "http_500", ""));
    await act(async () => { menuCb!("file.trackFiles"); });
    await waitFor(() => expect(document.body).toHaveTextContent("Couldn't open the picker. Try again."));
    pick.mockRestore();
    add.mockRestore();
  });
  it("Re-run Music Analysis", async () => {
    const run = vi.spyOn(api, "reanalyze").mockRejectedValue(new ApiError(0, "network", ""));
    await choose("file.reanalyze");
    await waitFor(() => expect(document.body).toHaveTextContent("BoothSync isn't responding."));
    run.mockRestore();
  });
  it("Copy YouTube Chapters while the analysis has failed: not that it is waited for", async () => {
    const get = vi.spyOn(api, "getExport").mockResolvedValue({ status: "blocked", blocked_reason: "no_analysis", chapters: null } as never);
    const analysis = vi.spyOn(api, "getAnalysis").mockResolvedValue({ status: "failed", job_id: "a1", progress: null } as never);
    await choose("file.chapters");
    await waitFor(() => expect(document.body).toHaveTextContent("No chapters yet. The music analysis failed."));
    get.mockRestore();
    analysis.mockRestore();
  });
});

describe("Copy YouTube Chapters", () => {
  const go = async () => {
    app();
    render(<ToastProvider><MemoryRouter initialEntries={["/p/p1/drops"]}><Frame /></MemoryRouter></ToastProvider>);
    await act(async () => { menuCb!("file.chapters"); });
  };
  it("copies and says so; a slow Mac is asked twice", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: write } }));
    const get = vi.spyOn(api, "getExport").mockRejectedValueOnce(new ApiError(0, "timeout", "")).mockResolvedValue({ status: "ready", chapters: { text: "0:00 Intro" } } as never);
    await go();
    await waitFor(() => expect(document.body).toHaveTextContent("Chapters copied"));
    expect(write).toHaveBeenCalledWith("0:00 Intro");
    expect(get).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(document.body).toHaveTextContent("Chapters copied"));
    vi.unstubAllGlobals();
    get.mockRestore();
  });
  it("nothing to copy yet: says what is missing", async () => {
    const get = vi.spyOn(api, "getExport").mockResolvedValue({ status: "blocked", blocked_reason: "no_edit", chapters: null } as never);
    await go();
    await waitFor(() => expect(document.body).toHaveTextContent("No chapters yet. Make your cut first."));
    get.mockRejectedValue(new ApiError(500, "http_500", ""));
    await act(async () => { menuCb!("file.chapters"); });
    await waitFor(() => expect(document.body).toHaveTextContent("Couldn't get the chapters. Try again."));
    get.mockRestore();
  });
});
