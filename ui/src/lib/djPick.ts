/** Saying who the DJ is in a 360 picture, for the views that follow them: kept with the camera's framing, as places in the whole picture. */
import { api } from "../api/client";
import type { Camera, DjPick, Recording } from "../api/types";
import { leadRec } from "./aim";
import type { SettingSteps } from "./settingSteps";
import { leadId } from "./sphere";

/** engine/src/boothsync/project/models.py PICKED */
const PICKED = "@360";
const SAME_MOMENT_S = 0.5;
const at4 = (n: number) => Math.round(n * 1e4) / 1e4;

const same = (a: DjPick, b: DjPick) => a.rec_id === b.rec_id && a.t === b.t && a.x === b.x && a.y === b.y;

/** Change the camera's picks, as one step of Undo. `after`: every time they changed, so what follows them is asked for again. */
async function change(projectId: string, camera: Camera, save: SettingSteps["save"], after: () => void, label: string, make: (dj: DjPick[]) => DjPick[]) {
  const id = leadId(camera);
  const was = (await api.getFraming(projectId)).framing[id]?.dj ?? [];
  const put = (dj: DjPick[]) => async () => {
    await api.patchFraming(projectId, { [id]: { dj } });
    after();
    return true;
  };
  await save(label, put(make(was)), put(was));
}

/** `place`: in the whole picture, 0 to 1; `t`: the recording's time. */
export const pickDj = (projectId: string, camera: Camera, rec: Recording, t: number, place: { x: number; y: number }, save: SettingSteps["save"], after: () => void) => {
  const pick: DjPick = { rec_id: leadRec(rec) + PICKED, t: Math.max(0, Math.round(t * 100) / 100), x: at4(place.x), y: at4(place.y) };
  return change(projectId, camera, save, after, "Pick the DJ", (dj) => [...dj.filter((p) => p.rec_id !== pick.rec_id || Math.abs(p.t - pick.t) > SAME_MOMENT_S), pick]);
};
/** `picks`: the ones to forget. */
export const unpickDj = (projectId: string, camera: Camera, picks: DjPick[], save: SettingSteps["save"], after: () => void) =>
  change(projectId, camera, save, after, "Clear the picked DJ", (dj) => dj.filter((p) => !picks.some((q) => same(p, q))));
