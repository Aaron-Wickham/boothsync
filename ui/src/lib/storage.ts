/**
 * Browser storage for what a drag changes (panel widths, the picture's height, lane sizes), written
 * when the drag settles, not on every pixel of it (audit U5): `localStorage.setItem` is synchronous
 * and a drag fires it sixty times a second otherwise.
 *
 * `writeSoon` keeps the newest value per key and writes it once nothing new has come for `SETTLE_MS`;
 * `writeNow` writes at once (a click: a toggle, a preset). Anything still waiting is written when the
 * page is hidden or closed, so a drag that ends with the window closing is still remembered. Storage
 * can be missing or throw (private window, cleared data): every write is guarded.
 *
 * Keys: `boothsync:` for what the app remembers on this Mac (layouts, lane sizes, dismissed jobs, tours,
 * a project's last step); the older `multicut:` keys are renamed once (renameKeys.ts).
 * Per-project keys end in the project id and are listed in `PROJECT_KEYS` so removing a project
 * removes them.
 */
import { onProjectRemoved } from "../api/client";

export const SETTLE_MS = 200;

const waiting = new Map<string, string | null>();
let timer: ReturnType<typeof setTimeout> | null = null;

function put(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* no storage: the value lasts until the window closes */
  }
}

/** Write everything `writeSoon` is holding, now. */
export function flushStorage(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  for (const [k, v] of waiting) put(k, v);
  waiting.clear();
}

/** Remember `value` (JSON) under `key` once the changes settle; null removes the key. */
export function writeSoon(key: string, value: unknown): void {
  waiting.set(key, value === null ? null : JSON.stringify(value));
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushStorage, SETTLE_MS);
}

/** Remember `value` (JSON) under `key` at once; null removes the key. A value waiting for the same key is dropped. */
export function writeNow(key: string, value: unknown): void {
  waiting.delete(key);
  put(key, value === null ? null : JSON.stringify(value));
}

/** The stored JSON under `key`, a value still waiting to be written included; null when absent or unreadable. */
export function readStored(key: string): unknown {
  try {
    const raw = waiting.has(key) ? waiting.get(key)! : window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushStorage);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushStorage();
  });
}

/** Every key kept per project, by its prefix (the project id follows). */
export const PROJECT_KEYS = ["boothsync:view:", "boothsync:new-cameras:", "boothsync:roles-chosen:", "boothsync:drops-walk:", "boothsync:clips-auto:", "boothsync:lanes:", "boothsync:editor-wait:", "boothsync:night:"];

/** Drop what this Mac remembers about a project (it was removed from BoothSync). */
export function forgetProject(projectId: string): void {
  for (const prefix of PROJECT_KEYS) {
    waiting.delete(prefix + projectId);
    put(prefix + projectId, null);
  }
}

// whoever removes a project (the projects list, today), its keys go with it
onProjectRemoved(forgetProject);
