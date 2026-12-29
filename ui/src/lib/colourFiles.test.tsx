import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { AddedColourFiles, ColourSettings } from "../api/types";
import { api, colourApi } from "../api/client";
import { ToastProvider } from "../ui/Toast";
import type { ColourHook } from "./colour";
import { SET } from "./colourLevel";
import { useColourFiles } from "./colourFiles";
import { SettingStepsContext, type Landed } from "./settingSteps";

const as = (name: string) => ({ cameras: [], files: [], look: { name, strength: 100 } }) as unknown as ColourSettings;

it("undo of an added file puts back the look there was when it was chosen, not when the picker opened", async () => {
  let chosen = (_: { paths: string[] }) => {};
  vi.spyOn(api, "pick").mockReturnValue(new Promise((r) => (chosen = r)) as ReturnType<typeof api.pick>);
  vi.spyOn(colourApi, "addFiles").mockResolvedValue({ ...as("natural"), added: ["f1"], failed: [], files: [{ id: "f1", name: "Film" }] } as unknown as AddedColourFiles);
  vi.spyOn(colourApi, "removeFile").mockResolvedValue(as("warm"));
  const setLook = vi.spyOn(colourApi, "setLook").mockResolvedValue(as("file"));
  const landed: Landed[] = [];
  const steps = {
    save: async () => true,
    change: async (_: string, run: () => Promise<Landed | null>) => {
      const l = await run();
      if (l) landed.push(l);
      return !!l;
    },
  };
  const run: ColourHook["run"] = async (change) => !!(await change("p1"));
  const { result, rerender } = renderHook(({ view }) => useColourFiles({ view, run } as ColourHook), {
    initialProps: { view: as("natural") },
    wrapper: ({ children }: { children: ReactNode }) => createElement(ToastProvider, null, createElement(SettingStepsContext.Provider, { value: steps }, children)),
  });
  let added!: Promise<void>;
  act(() => void (added = result.current.add(SET)));
  rerender({ view: as("warm") }); // changed in another window while Finder's picker was open
  await act(async () => (chosen({ paths: ["/l/film.cube"] }), added));
  await waitFor(() => expect(landed).toHaveLength(1));
  await act(async () => void (await landed[0].undo()));
  expect(setLook).toHaveBeenLastCalledWith("p1", { name: "warm", strength: 100 });
});
