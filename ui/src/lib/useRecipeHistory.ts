/** Undo inside All settings (⌘Z, ⇧⌘Z and the menu bar's): the recipes picked while it is open. The screen's own history waits behind it. */
import { useLayoutEffect, useRef } from "react";
import type { Recipe } from "../api/types";
import { useDialogUndo } from "./useDialogUndo";
import { sameRecipe, type ExportVideo } from "./useExportVideo";

/** moves this close together are one step (a held arrow key) */
const TOGETHER_MS = 600;

const still = (r: Recipe) => JSON.stringify(r.watermark && { ...r, watermark: { ...r.watermark, places: null } });
/** only the watermark was moved or sized */
const moved = (a: Recipe, b: Recipe) => !!a.watermark && still(a) === still(b);

export function useRecipeHistory({ recipe, change }: ExportVideo) {
  const h = useRef<{ now: Recipe | null; past: Recipe[]; next: Recipe[]; at: number }>({ now: null, past: [], next: [], at: 0 });
  // before any key can be pressed: an effect left for later would take a ⌘Z just made for a new change
  useLayoutEffect(() => {
    const s = h.current;
    if (!recipe || sameRecipe(recipe, s.now)) return;
    if (s.now) {
      const t = Date.now();
      const move = moved(s.now, recipe);
      if (!move || t - s.at > TOGETHER_MS) s.past.push(s.now);
      s.at = move ? t : 0;
      s.next = [];
    }
    s.now = recipe;
  }, [recipe]);
  const go = (back: boolean) => {
    const s = h.current;
    const to = (back ? s.past : s.next).pop();
    if (!to || !s.now) return;
    (back ? s.next : s.past).push(s.now);
    s.now = to; // known already: not a new step
    s.at = 0;
    change(() => to);
  };
  useDialogUndo(go);
}
