/** The user's own colour files as looks: added, taken off and re-labelled, each one step of the undo history. */
import { useRef } from "react";
import { api, colourApi } from "../api/client";
import type { AddedColourFiles, ColourFile, ColourLevel, ColourLook, ColourSettings, LogProfileId } from "../api/types";
import { useToast } from "../ui/Toast";
import type { ColourHook } from "./colour";
import { levelOf, savedOf, type Target } from "./colourLevel";
import { describeError } from "./errors";
import { useSettingSteps } from "./settingSteps";

const isSet = (level: ColourLevel) => Object.values(level).every((v) => v == null);
const setLook = (id: string, level: ColourLevel, look: ColourLook) => colourApi.setLook(id, isSet(level) ? look : { ...look, ...level });

/** The levels a file is the look of, each with its look. */
export const usersOf = (view: ColourSettings, file: string): { level: ColourLevel; look: ColourLook }[] => {
  const g = view.grade;
  const middle = (x: { start: number; end: number }) => (x.start + x.end) / 2;
  return [
    { level: {}, look: view.look },
    ...Object.entries(g?.looks ?? {}).map(([camera_id, look]) => ({ level: { camera_id }, look })),
    ...(g?.sections ?? []).map((s) => ({ level: { section_t: middle(s) }, look: s.look })),
    ...(g?.cuts ?? []).map((c) => ({ level: { cut_t: middle(c) }, look: c.look })),
  ].filter((u): u is { level: ColourLevel; look: ColourLook } => u.look?.file === file);
};

/** What to say when some of them could not be used. */
export function failedText(failed: AddedColourFiles["failed"]): string | null {
  if (!failed.length) return null;
  return failed.length === 1 ? `${failed[0].name} can't be used: ${failed[0].why}.` : `${failed.length} of the files can't be used.`;
}

export function useColourFiles(colour: ColourHook) {
  const steps = useSettingSteps();
  const toast = useToast();
  const { view, run } = colour;
  const latest = useRef(view);
  latest.current = view;

  /** Pick some, copy them in, and use the first on this level. */
  const add = async (target: Target) => {
    const level = levelOf(target);
    let paths: string[];
    try {
      paths = (await api.pick("looks")).paths;
    } catch (e) {
      return void toast(describeError(e, "Couldn't open the picker. Try again.", { plainOnly: true }));
    }
    const view = latest.current; // the picker may have been open a while: what an undo puts back is as it is now
    if (!paths.length || !view) return;
    const { look: own, back } = savedOf(view, target);
    const locked = back?.locked;
    const had = new Set(view.files?.map((f) => f.id));
    let got: AddedColourFiles | null = null;
    let why: unknown = null;
    let used = true;
    await steps.change("Add a LUT", async () => {
      const ok = await run(async (id) => {
        try {
          got = await colourApi.addFiles(id, paths);
          // copied in, whatever happens next: they show under Look, and the step takes them out again
          return await setLook(id, level, { name: "file", file: got.added[0], strength: 100 }).catch(() => ((used = false), got!));
        } catch (e) {
          why = e;
          throw e;
        }
      });
      if (!ok || !got) return null;
      const { added, files = [] } = got as AddedColourFiles;
      const fresh = files.filter((f) => added.includes(f.id) && !had.has(f.id));
      if (!used)
        return fresh.length ? {
          undo: () => run(async (id) => {
            let v = view;
            for (const f of fresh) v = await colourApi.removeFile(id, f.id);
            return v;
          }),
          redo: () => run(async (id) => {
            let v = view;
            for (const f of fresh) v = await colourApi.putFileBack(id, f);
            return v;
          }),
        } : null;
      return {
        undo: () => run(async (id) => {
          let v = await (own === null ? colourApi.followLook(id, level, locked) : target.kind === "set" ? colourApi.setLook(id, own) : colourApi.setLook(id, { ...own, ...level, locked }));
          for (const f of fresh) v = await colourApi.removeFile(id, f.id);
          return v;
        }),
        redo: () => run(async (id) => {
          for (const f of fresh) await colourApi.putFileBack(id, f);
          return setLook(id, level, { name: "file", file: added[0], strength: 100 });
        }),
      };
    });
    if (why) toast(describeError(why, "Couldn't add that file. Try again."));
    else if (!used) toast("Added, but not used yet. Choose it under Look.");
    else {
      const say = failedText((got as AddedColourFiles | null)?.failed ?? []);
      if (say) toast(say);
    }
  };

  const remove = async (file: ColourFile) => {
    if (!view) return;
    const back = usersOf(view, file.id);
    // a cut's look is the edit's: the engine takes a file off every other level itself
    const cuts = back.filter((u) => u.level.cut_t !== undefined);
    const ok = await steps.save(
      `Remove ${file.name}`,
      () => run(async (id) => {
        for (const c of cuts) await colourApi.followLook(id, c.level);
        return colourApi.removeFile(id, file.id);
      }),
      () => run(async (id) => {
        let v: ColourSettings = await colourApi.putFileBack(id, file);
        for (const u of back) v = await setLook(id, u.level, u.look);
        return v;
      }),
    ).catch(() => false);
    if (!ok) toast("Couldn't remove it. Try again.");
  };

  const madeFor = async (file: ColourFile, to: LogProfileId | null) => {
    const ok = await steps.save("Made for", () => run((id) => colourApi.madeFor(id, file.id, to)), () => run((id) => colourApi.madeFor(id, file.id, file.made_for))).catch(() => false);
    if (!ok) toast("Couldn't save that. Try again.");
  };
  return { add, remove, madeFor };
}
