/**
 * The Export panel's changes that are saved outside the export settings, each one step of the undo history
 * (lib/settingSteps.ts): Match colour, the look, how a camera was filmed, a recorder's channels.
 */
import { api, colourApi } from "../api/client";
import type { ColourSettings, ColourView, Project, RoomSound } from "../api/types";
import type { ColourHook } from "./colour";
import { useSettingSteps, type Landed } from "./settingSteps";
import type { ExportHook } from "./useExport";

type MatchPatch = Parameters<ExportHook["patchColour"]>[0];

/** What takes a Match colour change back: the same keys as they were. An automatic reference goes back to automatic. */
export function matchBefore(was: ColourView, patch: MatchPatch): MatchPatch {
  return {
    ...(patch.on !== undefined && { on: was.on }),
    ...(patch.reference_id !== undefined && { reference_id: was.reference_auto ? null : was.reference_id }),
    ...(patch.strength !== undefined && { strength: was.strength ?? 100 }),
  };
}

const matchLabel = (p: MatchPatch) => (p.on !== undefined ? `Match colour ${p.on ? "on" : "off"}` : p.strength !== undefined ? "Match strength" : "Match colour to");

/** What changed between two colour views, as a step; null when it is nothing of this project's (a colour file is every project's). */
export function colourStep(was: ColourSettings, is: ColourSettings, run: ColourHook["run"]): Landed | null {
  if (was.look.name !== is.look.name || was.look.strength !== is.look.strength) {
    const to = (l: ColourSettings["look"]) => () => run((id) => colourApi.setLook(id, l));
    return { label: was.look.name === is.look.name ? "Look strength" : "Look", undo: to(was.look), redo: to(is.look) };
  }
  const cam = is.cameras.find((c) => was.cameras.some((w) => w.camera_id === c.camera_id && w.choice !== c.choice));
  if (!cam) return null;
  const before = was.cameras.find((c) => c.camera_id === cam.camera_id)!.choice;
  const to = (choice: typeof before) => () => run((id) => colourApi.setCamera(id, cam.camera_id, choice));
  return { label: "How it was filmed", undo: to(before), redo: to(cam.choice) };
}

export function useExportSteps(project: Project, exp: ExportHook, colour: ColourHook) {
  const steps = useSettingSteps();
  const matchColour = (patch: MatchPatch) => {
    const was = exp.view?.colour;
    if (!was) return exp.patchColour(patch);
    const before = matchBefore(was, patch);
    return steps.save(matchLabel(patch), () => exp.patchColour(patch), () => exp.patchColour(before));
  };
  /** the colour hook with its changes recorded */
  const saveColour: ColourHook = {
    ...colour,
    run: async (change) => {
      const was = colour.view;
      let ok = false;
      await steps.change("Colour", async () => {
        let is: ColourSettings | null = null;
        ok = await colour.run(async (id) => (is = await change(id)));
        return ok && was && is ? colourStep(was, is, colour.run) : null;
      });
      return ok;
    },
  };
  /** After a recorder's channels were picked (the row saves them itself); `room` as it was before. */
  const channelsPicked = async (room: RoomSound) => {
    const before = room.recordings[0]?.audio_pair ?? 0;
    const to = (audio_pair: number) => async () => {
      await api.patchRoom(project.id, room.id, { audio_pair });
      await exp.refetch();
      return true;
    };
    await steps.change("Recorder channels", async () => {
      const now = (await api.getProject(project.id).catch(() => null))?.room_sounds?.find((r) => r.id === room.id)?.recordings[0]?.audio_pair ?? 0;
      return now === before ? null : { undo: to(before), redo: to(now) };
    });
  };
  return { matchColour, saveColour, channelsPicked };
}
