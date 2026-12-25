/**
 * Motion's numbers and presets (GET /api/motion): app-wide, so read once and shared by every panel. Saving,
 * renaming or deleting one of the user's own changes the list in place.
 */
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { EditView, EffectSetting, MotionCatalogue, MotionPreset } from "../api/types";
import { presetMatcher, presetOf } from "./motionNumbers";
import { learnPresets } from "./motionPresets";

interface State {
  data: MotionCatalogue | null;
  failed: boolean;
}
let state: State = { data: null, failed: false };
let asking = false;
const listeners = new Set<() => void>();
const set = (next: State) => {
  state = next;
  learnPresets(next.data ? presetMatcher(next.data.presets) : null);
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function load() {
  if (asking) return;
  asking = true;
  if (state.failed) set({ ...state, failed: false });
  Promise.resolve()
    .then(() => api.getMotion())
    .then(
      (data) => set({ data, failed: false }),
      () => set({ data: state.data, failed: true }),
    )
    .finally(() => (asking = false));
}

/** Rejects with the engine's words (a blank name, a built-in's name). */
async function save(name: string, setting: EffectSetting): Promise<MotionPreset> {
  const p = await api.saveMotionPreset(name, setting);
  const have = state.data;
  if (have) set({ ...state, data: { ...have, presets: have.presets.some((x) => x.id === p.id) ? have.presets.map((x) => (x.id === p.id ? p : x)) : [...have.presets, p] } });
  return p;
}
/** Rejects with the engine's words (a name another preset has). */
async function rename(id: string, name: string): Promise<MotionPreset> {
  const p = await api.renameMotionPreset(id, name);
  if (state.data) set({ ...state, data: { ...state.data, presets: state.data.presets.map((x) => (x.id === id ? p : x)) } });
  return p;
}
async function remove(id: string): Promise<void> {
  await api.deleteMotionPreset(id);
  if (state.data) set({ ...state, data: { ...state.data, presets: state.data.presets.filter((p) => p.id !== id) } });
}

/** `on` false: an older engine without Motion's numbers; nothing is asked for. */
export function useMotionCatalogue(on: boolean) {
  const s = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (on && !state.data && !state.failed) load();
  }, [on]);
  return { ...s, retry: load, save, rename, remove };
}

/** Which preset the whole set's (or the clip's) Motion is, as it stands on screen: the engine's answer only until the
 *  presets are read. Null on an older engine. */
export function useMotionPreset(view: EditView | null | undefined): { id: string; name: string } | null {
  const { data } = useMotionCatalogue(!!view?.motion);
  if (!view?.motion) return null;
  if (!data) return view.motion.preset;
  return presetOf({ own: view.effects.motion, below: [], kind: null }, view.effects, data.presets) ?? { id: "custom", name: "Custom" };
}

/** For tests: forget what was read. */
export const resetMotionCatalogue = () => {
  asking = false;
  set({ data: null, failed: false });
};
