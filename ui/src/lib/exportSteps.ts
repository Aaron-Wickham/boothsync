/**
 * The Export and Colour panels' changes that are saved outside the export settings, each one step of the undo history
 * (lib/settingSteps.ts): Match colour, a recorder's channels. How a camera was filmed records its own (CameraColour.tsx).
 */
import { api } from "../api/client";
import type { ColourView, Project, RoomSound } from "../api/types";
import { useSettingSteps } from "./settingSteps";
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

const matchLabel = (p: MatchPatch) => (p.on !== undefined ? `Match color ${p.on ? "on" : "off"}` : p.strength !== undefined ? "Match strength" : "Match color to");

export function useExportSteps(project: Project, exp: ExportHook) {
  const steps = useSettingSteps();
  const matchColour = (patch: MatchPatch) => {
    const was = exp.view?.colour;
    if (!was) return exp.patchColour(patch);
    const before = matchBefore(was, patch);
    return steps.save(matchLabel(patch), () => exp.patchColour(patch), () => exp.patchColour(before));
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
  return { matchColour, channelsPicked };
}
