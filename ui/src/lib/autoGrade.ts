/** A change to what Auto grade wrote (engine api/auto_colour.py), as one step of the undo history. */
import { ApiError, colourApi } from "../api/client";
import type { AutoGraded, ColourSettings } from "../api/types";
import { runOrGone, type ColourHook } from "./colour";
import type { SettingSteps } from "./settingSteps";

/** Resolves to null once it landed, else to why it didn't: the engine's own reason (409), or `failed`. */
export async function changeAuto(colour: ColourHook, steps: SettingSteps, label: string, ask: (id: string) => Promise<AutoGraded>, failed: string): Promise<string | null> {
  let why = failed;
  const landed = await steps
    .change(label, async () => {
      let is: AutoGraded | null = null;
      const ok = await colour.run(async (id) => {
        try {
          return (is = await ask(id));
        } catch (e) {
          if (e instanceof ApiError && e.status === 409 && e.detail) why = e.detail;
          throw e;
        }
      });
      if (!ok || !is) return null;
      const { before, after } = is as AutoGraded;
      const to = (s: AutoGraded["before"]) => () => runOrGone(colour.run)((id): Promise<ColourSettings> => colourApi.setAuto(id, s));
      return { undo: to(before), redo: to(after) };
    })
    .catch(() => false);
  return landed ? null : why;
}
