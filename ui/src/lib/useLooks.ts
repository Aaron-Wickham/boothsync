/**
 * The Looks the engine keeps (GET /api/looks): app-wide, so read once and shared. Until they are read, and with an
 * older engine, the app's own four stand in, and there is nothing to save or preview (`data` null).
 */
import { useEffect, useSyncExternalStore } from "react";
import { deleteLook, getLooks, renameLook, saveLook } from "../api/client";
import { refused } from "./errors";
import type { LookSettings, SavedLook } from "../api/types";

let state: SavedLook[] | null = null;
let asked = false;
let failed = false;
const listeners = new Set<() => void>();
const set = (next: SavedLook[] | null) => {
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
    .then(() => getLooks())
    .then(
      (r) => set(r.looks),
      (e) => {
        failed = refused(e);
        asked = false;
        set(state);
      }, // asked again the next time the panel opens
    );
}

/** Each rejects with the engine's words (a blank name, a name that is taken). */
async function save(name: string, settings: LookSettings): Promise<SavedLook> {
  const l = await saveLook(name, settings);
  if (state) set(state.some((x) => x.id === l.id) ? state.map((x) => (x.id === l.id ? l : x)) : [...state, l]);
  return l;
}
async function rename(id: string, name: string): Promise<SavedLook> {
  const l = await renameLook(id, name);
  if (state) set(state.map((x) => (x.id === id ? l : x)));
  return l;
}
async function remove(id: string): Promise<void> {
  await deleteLook(id);
  if (state) set(state.filter((x) => x.id !== id));
}

export function useLooks() {
  const data = useSyncExternalStore(subscribe, () => state);
  useEffect(load, []);
  const lost = useSyncExternalStore(subscribe, () => failed);
  return { data, failed: lost, again: load, own: data?.filter((l) => !l.builtin) ?? [], save, rename, remove };
}

/** For tests: forget what was read. */
export const resetLooks = () => {
  asked = false;
  failed = false;
  set(null);
};
