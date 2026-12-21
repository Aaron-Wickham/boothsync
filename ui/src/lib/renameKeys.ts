/**
 * What this Mac remembers (tours seen, layouts, lane sizes, a project's last step) was kept under
 * `setcut:` and `multicut:` (and `setcut.`) before the rename to BoothSync; it is `boothsync:` now. Run once, before
 * anything reads storage (main.tsx imports this first): each old key moves to its new name, unless the
 * new one is already there, which wins. Storage can be missing or throw: then nothing moves.
 */
const OLD_NAMES = ["setcut", "multicut"]; // then ":" (or "." for the timeline's camera count)
const isOld = (key: string) => OLD_NAMES.some((n) => key.startsWith(n + ":") || key.startsWith(n + "."));

export function renameStoredKeys(storage: Storage | undefined = typeof window !== "undefined" ? window.localStorage : undefined): number {
  let moved = 0;
  try {
    if (!storage) return 0;
    const old: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && isOld(key)) old.push(key);
    }
    for (const key of old) {
      const renamed = "boothsync" + key.slice(key.search(/[:.]/));
      const value = storage.getItem(key);
      if (value !== null && storage.getItem(renamed) === null) {
        storage.setItem(renamed, value);
        moved++;
      }
      storage.removeItem(key);
    }
  } catch {
    /* no storage, or full: the old keys stay, nothing is lost */
  }
  return moved;
}

renameStoredKeys();
