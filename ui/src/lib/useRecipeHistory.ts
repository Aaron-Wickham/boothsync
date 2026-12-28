/** Undo inside All settings (⌘Z, ⇧⌘Z and the menu bar's): the recipes picked while it is open, and the file's name and folder. The screen's own history waits behind it. */
import { useLayoutEffect, useRef } from "react";
import type { Recipe } from "../api/types";
import { useDialogUndo } from "./useDialogUndo";
import { sameRecipe, type ExportVideo } from "./useExportVideo";

/** moves this close together are one step (a held arrow key) */
const TOGETHER_MS = 600;

const still = (r: Recipe) => JSON.stringify(r.watermark && { ...r, watermark: { ...r.watermark, places: null } });
/** only the watermark was moved or sized */
const moved = (a: Recipe, b: Recipe) => !!a.watermark && still(a) === still(b);

interface FileNow {
  file_name: string | null;
  folder: string | null;
}
export interface FileHistory {
  now: FileNow;
  put: (p: FileNow) => unknown;
}
interface Step {
  recipe: Recipe;
  file: FileNow | null;
}
const sameFile = (a: FileNow | null, b: FileNow | null) => a?.file_name === b?.file_name && a?.folder === b?.folder;

export function useRecipeHistory({ recipe, change }: ExportVideo, saves?: FileHistory) {
  const h = useRef<{ now: Step | null; past: Step[]; next: Step[]; at: number }>({ now: null, past: [], next: [], at: 0 });
  const name = saves?.now.file_name;
  const folder = saves?.now.folder;
  // before any key can be pressed: an effect left for later would take a ⌘Z just made for a new change
  useLayoutEffect(() => {
    const s = h.current;
    if (!recipe) return;
    const file = name === undefined || folder === undefined ? null : { file_name: name, folder };
    if (s.now && sameRecipe(recipe, s.now.recipe) && sameFile(file, s.now.file)) return;
    if (s.now) {
      const t = Date.now();
      const move = sameFile(file, s.now.file) && moved(s.now.recipe, recipe);
      if (!move || t - s.at > TOGETHER_MS) s.past.push(s.now);
      s.at = move ? t : 0;
      s.next = [];
    }
    s.now = { recipe, file };
  }, [recipe, name, folder]);
  const go = (back: boolean) => {
    const s = h.current;
    const to = (back ? s.past : s.next).pop();
    if (!to || !s.now) return;
    const was = s.now;
    (back ? s.next : s.past).push(was);
    s.now = to; // known already: not a new step
    s.at = 0;
    if (!sameRecipe(to.recipe, was.recipe)) change(() => to.recipe);
    if (to.file && !sameFile(to.file, was.file)) void saves?.put(to.file);
  };
  useDialogUndo(go);
}
