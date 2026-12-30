/** A camera's own colour file put in use or dropped, as one undo step. */
import { colourApi } from "../api/client";
import type { LogProfileId, OwnFileChanged } from "../api/types";
import { runOrGone, type ColourHook } from "./colour";
import type { SettingSteps } from "./settingSteps";

/** The engine keeps the file a change takes the place of, so an undo and its redo each put back the one before. */
export function changeOwnFile(steps: SettingSteps, run: ColourHook["run"], profile: LogProfileId, label: string, change: (pid: string, p: LogProfileId) => Promise<OwnFileChanged>): Promise<boolean> {
  let before: string | null = null;
  const keeping = (doing: typeof change) => async (pid: string) => {
    const v = await doing(pid, profile);
    before = v.replaced;
    return v;
  };
  const swap = () => runOrGone(run)(keeping((pid, p) => (before ? colourApi.putOwnFileBack(pid, p, before) : colourApi.setFile(pid, p, null))));
  return steps.change(label, async () => ((await run(keeping(change))) ? { undo: swap, redo: swap } : null));
}

export const dropOwnFile = (steps: SettingSteps, run: ColourHook["run"], profile: LogProfileId) => changeOwnFile(steps, run, profile, "Use BoothSync's conversion", (pid, p) => colourApi.setFile(pid, p, null));
