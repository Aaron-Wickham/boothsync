/**
 * Which Look is being tried on the picture. The tiles (in the side panel) ask; the picture's `LookPreview` plays it.
 * Only this is shared: nothing here knows the edit, so a preview can't change it or reach undo.
 */
import { useSyncExternalStore } from "react";
import type { LookSettings } from "../api/types";

export interface LookAsk {
  id: string;
  name: string;
  settings: LookSettings;
  /** from the play button: with the music, once through. Else the pointer or the focus: silent, until it leaves */
  pressed: boolean;
}
interface State {
  ask: LookAsk | null;
  /** a picture that can play one is on screen */
  stage: boolean;
  /** the Look whose cuts couldn't be had, after its play button was pressed */
  failed: string | null;
}

let state: State = { ask: null, stage: false, failed: null };
/** the set itself is playing: the pointer crossing a tile doesn't take the picture from it */
let busy: () => boolean = () => false;
const listeners = new Set<() => void>();
const set = (next: State) => {
  state = next;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const lookPreview = {
  start(ask: LookAsk) {
    if (!state.stage || (!ask.pressed && busy())) return;
    set({ ...state, ask, failed: null });
  },
  /** `id`: only if that one is still the one playing */
  stop(id?: string) {
    if (state.ask && (id === undefined || state.ask.id === id)) set({ ...state, ask: null });
  },
  fail(ask: LookAsk) {
    if (state.ask === ask) set({ ...state, ask: null, failed: ask.pressed ? ask.id : null });
  },
  clearFailed() {
    if (state.failed) set({ ...state, failed: null });
  },
  /** The picture is there; returns what to call when it goes. */
  stage(isBusy: () => boolean) {
    busy = isBusy;
    set({ ask: null, stage: true, failed: null });
    return () => {
      if (busy !== isBusy) return;
      busy = () => false;
      set({ ask: null, stage: false, failed: null });
    };
  },
};

export const useLookPreview = () => useSyncExternalStore(subscribe, () => state);
