import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisView } from "../api/types";

vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { patchOverrides: vi.fn() } };
});
import { api, ApiError } from "../api/client";
import { ready } from "../test/analysisFixtures";
import type { Edit } from "./songMapEdit";
import { REJECTED_MS, useSongMapEdits } from "./useSongMapEdits";

const patchOverrides = api.patchOverrides as unknown as ReturnType<typeof vi.fn>;
const edit = (label: string): Edit => ({ ops: [{ op: "merge_songs", t: 100 }], label, done: `${label} done.` });

function mount() {
  const said: string[] = [];
  const hook = renderHook(
    ({ view }: { view: AnalysisView }) =>
      useSongMapEdits({
        projectId: "p1", view, data: view as unknown as AnalysisData, readOnly: false,
        accept: (v) => hook.rerender({ view: v }), refetch: () => {}, announce: (t) => void said.push(t),
        selection: null, setSelection: () => {},
      }),
    { initialProps: { view: ready() } },
  );
  return { hook, said };
}

beforeEach(() => vi.clearAllMocks());

describe("useSongMapEdits: an undo the engine refuses (U13)", () => {
  it("is left out, so the next Undo reaches the step under it instead of sending the refused one again", async () => {
    const { hook, said } = mount();
    patchOverrides.mockResolvedValue(ready());
    act(() => hook.result.current.submit(edit("First")));
    await waitFor(() => expect(hook.result.current.save.kind).toBe("saved"));
    act(() => hook.result.current.submit(edit("Second")));
    await waitFor(() => expect(patchOverrides).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(hook.result.current.save.kind).toBe("saved"));
    expect(hook.result.current.undoLabel).toBe("Second");

    patchOverrides.mockRejectedValueOnce(new ApiError(400, "invalid_op", "can't restore"));
    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.save.kind).toBe("rejected"));
    expect(hook.result.current.save).toEqual({ kind: "rejected", text: `Couldn't undo "Second", so that step was left out.` });
    expect(said.at(-1)).toBe(`Couldn't undo "Second", so that step was left out.`);
    // not stuck: the step under it is next, and it goes through
    expect(hook.result.current.undoLabel).toBe("First");
    patchOverrides.mockResolvedValue(ready());
    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.redoLabel).toBe("First"));
    expect(hook.result.current.undoLabel).toBeNull();
  });

  it("why a change was refused goes once it has been up a while: nothing waits behind it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { hook } = mount();
      patchOverrides.mockRejectedValueOnce(new ApiError(400, "invalid_op", "the music must last at least 10 s (start 2:04.8, end 2:04.9)"));
      act(() => hook.result.current.submit(edit("First")));
      await waitFor(() => expect(hook.result.current.save).toEqual({ kind: "rejected", text: "Not saved: the music must last at least 10 seconds." }));
      act(() => void vi.advanceTimersByTime(REJECTED_MS + 100));
      expect(hook.result.current.save.kind).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders its steps by the shared counter: a later gesture is stamped greater (U9)", async () => {
    const { hook } = mount();
    patchOverrides.mockResolvedValue(ready());
    act(() => hook.result.current.submit(edit("First")));
    await waitFor(() => expect(hook.result.current.save.kind).toBe("saved"));
    const first = hook.result.current.undoAt!;
    act(() => hook.result.current.submit(edit("Second")));
    await waitFor(() => expect(hook.result.current.undoLabel).toBe("Second"));
    expect(hook.result.current.undoAt!).toBeGreaterThan(first);
  });
});

it("a change that can't be saved can be discarded: later edits and Undo work again", async () => {
  const { hook } = mount();
  patchOverrides.mockResolvedValue(ready());
  act(() => hook.result.current.submit(edit("First")));
  await waitFor(() => expect(hook.result.current.save.kind).toBe("saved"));
  patchOverrides.mockRejectedValue(new ApiError(500, "http_500", ""));
  act(() => {
    hook.result.current.submit(edit("Second"));
    hook.result.current.submit(edit("Built on it"));
  });
  await waitFor(() => expect(hook.result.current.save.kind).toBe("failed"));
  act(() => hook.result.current.discard());
  expect(hook.result.current.save.kind).toBe("idle");
  expect(hook.result.current.undoLabel).toBe("First");
  patchOverrides.mockClear().mockResolvedValue(ready());
  act(() => hook.result.current.undo());
  await waitFor(() => expect(hook.result.current.redoLabel).toBe("First"));
  expect(patchOverrides).toHaveBeenCalledTimes(1);
});
