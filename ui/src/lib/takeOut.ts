/** Taking cameras, room sounds and recordings out of the project and putting them back: the two halves of every add and
 * remove on Import. What came out is the engine's (`Removed`) and is handed back as it was. */
import { api, ApiError } from "../api/client";
import type { Project, Removed } from "../api/types";
import type { Ask } from "./settingSteps";
import { anglesOf } from "./sphere";

type Refetch = () => Promise<unknown> | void;

/** `take` removes something and answers with what came out; `back` puts that back, and `again` stands in when nothing had
 * come out yet (an import stopped before it added anything). `gone`: what to put back when it was already gone. */
export function outAndBack(projectId: string, take: () => Promise<Removed[]>, onChanged: Refetch, more: { again?: () => Promise<unknown>; gone?: Removed } = {}): { out: Ask; back: Ask } {
  let held: Removed[] = [];
  const landed = async () => {
    await Promise.resolve(onChanged()).catch(() => undefined); // it is done: the next refetch catches up
    return true;
  };
  return {
    out: async () => {
      try {
        held = await take();
      } catch (e) {
        if (!more.gone || !(e instanceof ApiError) || e.status !== 404) throw e;
        held = [more.gone];
      }
      return landed();
    },
    back: async () => {
      if (held.length) await api.putBack(projectId, held);
      else await more.again?.();
      return landed();
    },
  };
}

/** Takes these recordings out one after another; pressed again after one failed, it goes on from there. */
export function takeRecordings(projectId: string, ids: string[]): () => Promise<Removed[]> {
  let left = ids;
  let out: Removed[] = [];
  return async () => {
    if (!left.length) [left, out] = [ids, []];
    while (left.length) {
      out = [...out, (await api.deleteRecording(projectId, left[0])).removed];
      left = left.slice(1);
    }
    return out;
  };
}

/** Takes a camera out: all angles of a 360 one, its first last (it goes back first). Pressed again after one failed, it goes on from there. */
export function takeCameras(projectId: string, leadCam: string, project: { readonly current: Pick<Project, "cameras"> }): () => Promise<Removed[]> {
  let out: Removed[] = [];
  let left: string[] = [];
  return async () => {
    if (!left.length) {
      out = [];
      left = anglesOf(project.current.cameras, leadCam).map((c) => c.id).reverse();
      if (!left.length) left = [leadCam];
    }
    while (left.length) {
      out = [...out, (await api.deleteCamera(projectId, left[0])).removed];
      left = left.slice(1);
    }
    return out;
  };
}
