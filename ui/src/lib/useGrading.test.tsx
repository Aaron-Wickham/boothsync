import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const events = vi.hoisted(() => ({ on: new Set<(e: unknown) => void>() }));
vi.mock("./engine", async (real) => ({
  ...(await real<object>()),
  useEngineLost: () => false,
  useEngineEvents: (fn: (e: unknown) => void) => {
    events.on.clear();
    events.on.add(fn);
  },
}));
import { colourApi } from "../api/client";
import type { ColourLook, ColourSettings, Grade } from "../api/types";
import { LightTool } from "../components/colour/Tools";
import { ToastProvider } from "../ui/Toast";
import { useColour } from "./colour";
import { SET } from "./colourLevel";
import { Drafts, NEW_GRADE, oneColour } from "./grading";
import { SettingStepsContext, useSettingHistory, type SettingHistory } from "./settingSteps";
import type { ColourStage, Picking } from "./useColourStage";
import { useGrading, type Grading } from "./useGrading";

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const wrapper = ({ children }: { children: ReactNode }) => <ToastProvider>{children}</ToastProvider>;
let grade: Grade;
let look: ColourLook;
const view = () => ({ cameras: [], profiles: [], looks: [], files: [], match: { on: false, curves: {} }, look, grade: { all: grade, cameras: {}, looks: {} } }) as unknown as ColourSettings;
const changed = () => events.on.forEach((fn) => fn({ type: "project_changed", project_id: "p" }));

beforeEach(() => {
  grade = NEW_GRADE;
  look = { name: "warm", strength: 100 };
  vi.spyOn(colourApi, "get").mockImplementation(async () => view());
});
afterEach(() => vi.restoreAllMocks());

const useSet = () => useGrading("p", useColour("p"), SET, null);

it("keeps the first change while a slow read is on its way, and builds the second on it", async () => {
  let slow = 0;
  vi.spyOn(colourApi, "get").mockImplementation(async () => {
    const v = view();
    await new Promise((r) => setTimeout(r, slow));
    return v;
  });
  vi.spyOn(colourApi, "setGrade").mockImplementation(async (_id, _at, next) => {
    grade = next!;
    changed(); // the engine tells every window before it answers
    return view();
  });
  const { result } = renderHook(useSet, { wrapper });
  await waitFor(() => expect(result.current.look.name).toBe("warm"));
  slow = 250;
  act(() => result.current.save("Exposure", { ...result.current.grade, exposure: 1 }));
  await wait(120);
  expect(result.current.grade.exposure).toBe(1);
  act(() => result.current.save("Contrast", { ...result.current.grade, contrast: 20 }));
  await wait(400);
  expect(grade).toMatchObject({ exposure: 1, contrast: 20 });
  expect(result.current.grade).toMatchObject({ exposure: 1, contrast: 20 });
});

it("saves the set's look again when it goes straight back", async () => {
  const set = vi.spyOn(colourApi, "setLook").mockImplementation(async (_id, l) => {
    await new Promise((r) => setTimeout(r, 60));
    look = { name: l.name, strength: l.strength } as ColourLook;
    return view();
  });
  const { result } = renderHook(useSet, { wrapper });
  await waitFor(() => expect(result.current.look.name).toBe("warm"));
  act(() => result.current.saveLook("Look strength", { ...look, strength: 50 }));
  act(() => result.current.saveLook("Look strength", { ...look, strength: 100 }));
  await wait(300);
  expect(set.mock.calls.map((c) => c[1].strength)).toEqual([50, 100]);
  expect(result.current.look.strength).toBe(100);
});

it("puts the picked white on the grade as it is when the spot is clicked", async () => {
  vi.spyOn(colourApi, "setGrade").mockImplementation(async (_id, _at, next) => ((grade = next!), view()));
  const pick = vi.spyOn(colourApi, "pick").mockResolvedValue({ white: { temperature: -10, tint: 2 }, hue: null } as never);
  let picking: Picking | null = null;
  function Tool() {
    const colour = useColour("p");
    const [p, setPicking] = useState<Picking | null>(null);
    picking = p;
    return <LightTool projectId="p" disabled={!colour.view} grading={useGrading("p", colour, SET, null)} stage={{ picking: p, setPicking } as unknown as ColourStage} />;
  }
  render(<Tool />, { wrapper });
  await wait(20);
  fireEvent.click(screen.getByRole("button", { name: "Pick white" }));
  const box = screen.getByRole("textbox", { name: "Exposure, number" });
  fireEvent.change(box, { target: { value: "1" } });
  fireEvent.blur(box);
  await wait(80);
  await act(async () => void (await picking!.done({ rec: "r", of: "preview", rgb: [0.5, 0.5, 0.5] })));
  await wait(80);
  expect(pick.mock.calls[0][1].grade.exposure).toBe(1);
  expect(grade).toMatchObject({ exposure: 1, temperature: -10, tint: 2 });
});

it("lets an undo go when its camera was removed", async () => {
  let gone = false;
  vi.spyOn(colourApi, "setGrade").mockImplementation(async () => {
    if (gone) throw Object.assign(new Error("gone"), { status: 404 });
    return view();
  });
  const said: boolean[] = [];
  let steps!: SettingHistory;
  let grading!: Grading;
  const Inner = () => ((grading = useGrading("p", useColour("p"), { kind: "camera", id: "c1" }, null)), null);
  const Screen = () => {
    steps = useSettingHistory("p", (_dir, _label, x) => said.push(x));
    return (
      <SettingStepsContext.Provider value={steps}>
        <Inner />
      </SettingStepsContext.Provider>
    );
  };
  render(<Screen />, { wrapper });
  await wait(20);
  act(() => grading.save("Exposure", { ...NEW_GRADE, exposure: 1 }));
  await wait(80);
  expect(steps.undoLabel).toBe("Exposure");
  gone = true;
  await act(async () => void (await steps.undo()));
  expect(said).toEqual([true]);
  expect(steps.undoLabel).toBeNull();
});

it("draws the one colour alone again after an undo, and with the range being dragged", async () => {
  const ask = vi.spyOn(Drafts.prototype, "ask").mockImplementation(() => undefined);
  grade = { ...NEW_GRADE, exposure: 1, colours: { red: oneColour(27) } };
  const only = (g: Grade) => g.colours.red ?? null;
  const { result } = renderHook(() => useGrading("p", useColour("p"), SET, only), { wrapper });
  await waitFor(() => expect(ask.mock.lastCall?.[0].grade.exposure).toBe(1));
  grade = { ...grade, exposure: 0 };
  act(changed);
  await waitFor(() => expect(ask.mock.lastCall?.[0].grade.exposure).toBe(0));
  act(() => result.current.drag({ ...grade, colours: { red: oneColour(27, 80) } }));
  expect(ask.mock.lastCall?.[0].only).toMatchObject({ range: 80 });
});

it("with nothing under the playhead, nothing is saved: never on the whole set instead", async () => {
  const set = vi.spyOn(colourApi, "setGrade");
  const setLook = vi.spyOn(colourApi, "setLook");
  let grading!: Grading;
  const Inner = () => ((grading = useGrading("p", useColour("p"), null, null)), null);
  render(<Inner />, { wrapper });
  await wait(20);
  act(() => (grading.drag({ ...NEW_GRADE, exposure: 1 }), grading.save("Exposure", { ...NEW_GRADE, exposure: 1 }), grading.saveLook("Look", { name: "mono", strength: 100 })));
  await wait(50);
  expect(set).not.toHaveBeenCalled();
  expect(setLook).not.toHaveBeenCalled();
});
