/** Try again sends what failed, and what is held is for the open clip only. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { EditSettings, EditView, Shot } from "../api/types";
import { analysisData } from "../test/analysisFixtures";
import { project } from "../test/fixtures";
import type { EditHook } from "./useEdit";
import { useEditActions } from "./useEditActions";

const shots = [{ start: 0, end: 10, camera_id: "c1", locked: true }, { start: 10, end: 20, camera_id: "c2", locked: false }] as Shot[];
const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const view = { status: "ready", edit: { shots }, settings } as unknown as EditView;
const generate = vi.fn(async () => false);
const applyOps = vi.fn(async (): Promise<boolean> => false);
const setSettings = vi.fn(async (_p: unknown, _l?: string) => true);
const refetch = vi.fn(async (): Promise<EditView | null> => view);
const setEffects = vi.fn(async () => false);
const speak = vi.fn();
const edit = { view, error: null, refused: null, saving: false, generate, applyOps, setSettings, setEffects, refetch } as unknown as EditHook;
const proj = project();
const brief = { phase: "ready", pct: 100 } as never;
const data = analysisData();
const mount = () =>
  renderHook(({ clipId }: { clipId: string | null }) => useEditActions({ edit, clipId, project: proj, shots, engineLost: false, analysis: brief, speak, data }), { initialProps: { clipId: "a" as string | null } });

beforeEach(() => vi.clearAllMocks());

it.each([
  ["Re-cut all drops", (r: ReturnType<typeof mount>["result"]) => r.current.rerollMany([{ start: 0, end: 10 }, { start: 10, end: 20 }], "Re-cut all drops")],
  ["Update cuts", (r: ReturnType<typeof mount>["result"]) => r.current.updateEdit()],
  ["a re-cut of some cuts", (r: ReturnType<typeof mount>["result"]) => r.current.rerollRange({ start: 10, end: 20 })],
])("Try again after a failed %s sends exactly that again, every time", async (_, go) => {
  const { result } = mount();
  await act(async () => go(result));
  expect(result.current.genFail).not.toBeNull();
  await act(async () => result.current.retryGenerate());
  await act(async () => result.current.retryGenerate());
  const sent = generate.mock.calls as unknown[][];
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
});

it("a failure, the cuts set by hand and the unlock question go when another clip opens", async () => {
  const h = mount();
  await act(async () => h.result.current.updateEdit());
  await act(async () => h.result.current.askUnlock({ start: 0, end: 20 }));
  expect(h.result.current.genFail).not.toBeNull();
  h.rerender({ clipId: "b" });
  expect(h.result.current.genFail).toBeNull();
  expect(h.result.current.unlockAsk).toBeNull();
  await act(async () => h.result.current.retryGenerate());
  expect(generate).toHaveBeenCalledTimes(1);
});

it("a save that fails after another clip opened is not said about that one", async () => {
  const h = mount();
  let answer!: (ok: boolean) => void;
  applyOps.mockReturnValueOnce(new Promise<boolean>((r) => (answer = r)));
  act(() => h.result.current.moveEdge(10, 11));
  h.rerender({ clipId: "b" });
  speak.mockClear();
  await act(async () => answer(false));
  expect(h.result.current.saveFail).toBeNull();
  expect(speak).not.toHaveBeenCalled();
});

it("a list of overrides is made from the settings saved when its turn comes", async () => {
  const { result } = mount();
  await act(async () => result.current.setKind("drop", { rate: 4 }));
  const make = setSettings.mock.calls[0][0] as (v: EditView) => Partial<EditSettings>;
  const now = { ...view, settings: { ...settings, kind_overrides: { groove: { rate: 16 } } } } as EditView;
  expect(Object.keys(make(now).kind_overrides ?? {}).sort()).toEqual(["drop", "groove"]);
});

it("Try again after a Motion change that wasn't saved sends the change again, and says when it is", async () => {
  const { result } = mount();
  await act(async () => result.current.setMotionStyle({ aim_at_dj: true }, "Aim on.", "Change Motion"));
  expect(result.current.saveFail).toBe("Try again.");
  setEffects.mockResolvedValueOnce(true);
  await act(async () => result.current.retrySave());
  const sent = setEffects.mock.calls as unknown[][];
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(refetch).toHaveBeenCalledTimes(1); // on the edit as it is now
  expect(result.current.saveFail).toBeNull();
  expect(result.current.fxSave).toBe(true);
  expect(speak).toHaveBeenLastCalledWith("Aim on.");
});

it("Try again never merges twice: an edit whose cuts changed took the first one", async () => {
  const { result } = mount();
  await act(async () => result.current.mergeNext(shots[0]));
  await act(async () => result.current.retrySave());
  expect(applyOps).toHaveBeenCalledTimes(2); // the cuts were as before: it is sent
  refetch.mockResolvedValueOnce({ ...view, edit: { ...view.edit, shots: [{ ...shots[0], end: 20 }] } } as EditView);
  await act(async () => result.current.retrySave());
  expect(applyOps).toHaveBeenCalledTimes(2);
  expect(result.current.saveFail).toBeNull();
});
