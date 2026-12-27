/** The user's own colour files as looks: added, taken off and re-labelled, each one step of the undo history. */
import { api, colourApi } from "../api/client";
import type { AddedColourFiles, ColourFile, ColourLook, ColourSettings, LogProfileId } from "../api/types";
import { useToast } from "../ui/Toast";
import type { ColourHook } from "./colour";
import { describeError } from "./errors";
import { useSettingSteps } from "./settingSteps";

const setLook = (id: string, cam: string | null, look: ColourLook) => colourApi.setLook(id, cam === null ? look : { ...look, camera_id: cam });

/** The levels a file is the look of: null for the whole set, else a camera's id. */
export const usersOf = (view: ColourSettings, file: string): (string | null)[] => [
  ...(view.look.file === file ? [null] : []),
  ...Object.entries(view.grade?.looks ?? {}).filter(([, l]) => l.file === file).map(([cam]) => cam),
];

/** What to say when some of them could not be used. */
export function failedText(failed: AddedColourFiles["failed"]): string | null {
  if (!failed.length) return null;
  return failed.length === 1 ? `${failed[0].name} can't be used: ${failed[0].why}.` : `${failed.length} of the files can't be used.`;
}

export function useColourFiles(colour: ColourHook) {
  const steps = useSettingSteps();
  const toast = useToast();
  const { view, run } = colour;

  /** Pick some, copy them in, and use the first on this level (`own`: the look it has now, null when a camera has none). */
  const add = async (camera: string | null, own: ColourLook | null) => {
    let paths: string[];
    try {
      paths = (await api.pick("looks")).paths;
    } catch (e) {
      return void toast(describeError(e, "Couldn't open the picker. Try again.", { plainOnly: true }));
    }
    if (!paths.length || !view) return;
    const had = new Set(view.files?.map((f) => f.id));
    let got: AddedColourFiles | null = null;
    let why: unknown = null;
    await steps.change("Add a LUT", async () => {
      const ok = await run(async (id) => {
        try {
          got = await colourApi.addFiles(id, paths);
          return await setLook(id, camera, { name: "file", file: got.added[0], strength: 100 });
        } catch (e) {
          why = e;
          throw e;
        }
      });
      if (!ok || !got) return null;
      const { added, files = [] } = got as AddedColourFiles;
      const fresh = files.filter((f) => added.includes(f.id) && !had.has(f.id));
      return {
        undo: () => run(async (id) => {
          let v = await (own === null && camera !== null ? colourApi.followLook(id, camera) : setLook(id, camera, own!));
          for (const f of fresh) v = await colourApi.removeFile(id, f.id);
          return v;
        }),
        redo: () => run(async (id) => {
          for (const f of fresh) await colourApi.putFileBack(id, f);
          return setLook(id, camera, { name: "file", file: added[0], strength: 100 });
        }),
      };
    });
    if (why) toast(describeError(why, "Couldn't add that file. Try again."));
    else {
      const say = failedText((got as AddedColourFiles | null)?.failed ?? []);
      if (say) toast(say);
    }
  };

  const remove = async (file: ColourFile) => {
    if (!view) return;
    const back = usersOf(view, file.id).map((cam) => [cam, cam === null ? view.look : view.grade!.looks[cam]] as const);
    const ok = await steps.save(
      `Remove ${file.name}`,
      () => run((id) => colourApi.removeFile(id, file.id)),
      () => run(async (id) => {
        let v: ColourSettings = await colourApi.putFileBack(id, file);
        for (const [cam, look] of back) v = await setLook(id, cam, look);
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
