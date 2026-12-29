/** The grades the app keeps under a name (GET /api/grade-presets): read once and shared, for every project. */
import { useEffect, useSyncExternalStore } from "react";
import { colourApi } from "../api/client";
import { refused } from "./errors";
import type { ColourLevel, GradePreset } from "../api/types";

let state: GradePreset[] | null = null;
let asked = false;
let failed = false;
const listeners = new Set<() => void>();
const set = (next: GradePreset[] | null) => {
  state = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function load() {
  if (asked) return;
  asked = true;
  failed = false;
  Promise.resolve()
    .then(() => colourApi.presets())
    .then(
      (r) => set(r.presets),
      (e) => {
        failed = refused(e);
        asked = false;
        set(state);
      }, // asked again the next time the tool opens
    );
}

/** Each rejects with the engine's words. */
async function save(projectId: string, level: ColourLevel, name: string): Promise<GradePreset> {
  const p = await colourApi.savePreset(projectId, level, name);
  if (state) set(state.some((x) => x.id === p.id) ? state.map((x) => (x.id === p.id ? p : x)) : [...state, p]);
  return p;
}
async function rename(id: string, name: string): Promise<GradePreset> {
  const p = await colourApi.renamePreset(id, name);
  if (state) set(state.map((x) => (x.id === id ? p : x)));
  return p;
}
async function remove(id: string): Promise<void> {
  await colourApi.removePreset(id);
  if (state) set(state.filter((x) => x.id !== id));
}

export function useGradePresets() {
  const data = useSyncExternalStore(subscribe, () => state);
  useEffect(load, []);
  const lost = useSyncExternalStore(subscribe, () => failed);
  return { data, failed: lost, again: load, save, rename, remove };
}

/** For tests: forget what was read. */
export const resetGradePresets = () => {
  asked = false;
  failed = false;
  set(null);
};
