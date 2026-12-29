/** What belongs to one clip stays with it when another opens while its request is on the way. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Clip, EditView } from "../api/types";
import { analysisData } from "../test/analysisFixtures";
import { useClipStep } from "./useClipStep";
import type { ClipsHook } from "./useClips";
import type { EditHook } from "./useEdit";

const answers: ((ok: boolean) => void)[] = [];
const later = () => new Promise<boolean>((r) => answers.push(r));
const generate = vi.fn(later);
const applyOps = vi.fn((_ops: unknown[]) => later());
const speak = vi.fn();
const clips = { clips: [{ id: "a", start: 100, end: 130 }, { id: "b", start: 400, end: 430 }] as Clip[], refetch: vi.fn() } as unknown as ClipsHook;
const spans: Record<string, { start: number; end: number }> = { a: { start: 100, end: 130 }, b: { start: 400, end: 430 } };
const viewOf = (id: string, status = "ready") => ({ status, edit: status === "none" ? null : {}, clip: { id, ...spans[id] } }) as unknown as EditView;
const data = analysisData();
const mount = (status = "ready") =>
  renderHook(
    ({ id, shown }: { id: string; shown: string }) =>
      useClipStep({ clipId: id, clips, edit: { view: viewOf(shown, status), error: null, refused: null, generate, applyOps } as unknown as EditHook, data, blocked: null, speak }),
    { initialProps: { id: "a", shown: "a" } },
  );
const answer = (i: number, ok: boolean) => act(async () => answers[i](ok));

beforeEach(() => {
  vi.clearAllMocks();
  answers.length = 0;
});

it("a re-cut that fails after another clip opened is not that clip's failure", async () => {
  const h = mount();
  act(() => h.result.current.recut());
  expect(h.result.current.recutting).toBe(true);
  h.rerender({ id: "b", shown: "b" });
  expect(h.result.current.recutting).toBe(false);
  await answer(0, false);
  expect(h.result.current.failed).toBeNull();
  act(() => h.result.current.retry());
  expect(generate).toHaveBeenCalledTimes(1);
});

it("a first copy that fails is there to try again when its clip is opened again", async () => {
  const h = mount("none");
  expect(h.result.current.making).toBe(true);
  h.rerender({ id: "b", shown: "a" }); // b's own edit is not read yet: nothing is made for it
  expect(generate).toHaveBeenCalledTimes(1);
  expect(h.result.current.making).toBe(false);
  await answer(0, false);
  expect(h.result.current.failed).toBeNull();
  h.rerender({ id: "a", shown: "a" });
  expect(h.result.current.failed).toBe("copy");
  act(() => h.result.current.retry());
  expect(generate).toHaveBeenLastCalledWith({ copy: true });
});

it("a length still saving on one clip is not the next one's", async () => {
  const h = mount();
  act(() => void h.result.current.move("end", 4));
  h.rerender({ id: "b", shown: "b" });
  act(() => void h.result.current.move("end", 4));
  const sent = applyOps.mock.calls.map(([ops]) => (ops as { start: number; end: number }[])[0]);
  expect(sent[0].start).toBe(100);
  expect(sent[1].start).toBe(400);
  // the first one's answer does not forget what was asked of the second
  await answer(0, true);
  act(() => void h.result.current.move("end", 4));
  expect((applyOps.mock.calls[2][0] as { end: number }[])[0].end).toBeGreaterThan(sent[1].end);
});
