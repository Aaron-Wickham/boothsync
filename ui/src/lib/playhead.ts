import { useRef, useSyncExternalStore } from "react";

/**
 * The playhead's time, outside React (audit U1). The clock writes it every frame while playing; only what
 * truly draws per-frame time reads it with `usePlayhead` (the playhead line, the timecode). Everything else
 * reads a value derived from it with `usePlayheadSelect`, and re-renders only when that value changes (the
 * camera on air, the song under the playhead), or reads `get()` when it acts (a key, a click).
 */
export class PlayheadStore {
  private t: number;
  private listeners = new Set<() => void>();

  constructor(t = 0) {
    this.t = t;
  }

  get = (): number => this.t;

  set(t: number): void {
    if (t === this.t) return;
    this.t = t;
    for (const l of [...this.listeners]) l();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** How many readers are subscribed (tests). */
  get readers(): number {
    return this.listeners.size;
  }
}

/** The playhead time: re-renders the caller every frame while playing. Use it only in small leaf components. */
export function usePlayhead(store: PlayheadStore): number {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/**
 * A value derived from the playhead: the caller re-renders only when it changes (`isEqual`, default
 * `Object.is`). `select` may be a new function every render; it is called once per playhead move.
 */
export function usePlayheadSelect<T>(store: PlayheadStore, select: (t: number) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ t: number; select: (t: number) => T; v: T } | null>(null);
  const getSnapshot = (): T => {
    const t = store.get();
    const l = last.current;
    if (l && l.t === t && l.select === select) return l.v;
    const v = select(t);
    if (l && isEqual(l.v, v)) {
      last.current = { t, select, v: l.v };
      return l.v;
    }
    last.current = { t, select, v };
    return v;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
