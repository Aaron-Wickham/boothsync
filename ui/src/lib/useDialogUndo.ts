/** ⌘Z, ⇧⌘Z and the menu bar's Undo and Redo inside a full window (All settings, Check framing): the one opened last has them. */
import { useEffect, useRef } from "react";
import { useMenuHandler } from "./appMenu";
import { isTyping } from "./shortcuts";

const open: object[] = [];

export function useDialogUndo(go: (back: boolean) => void) {
  const live = useRef(go);
  live.current = go;
  useMenuHandler("dialog.edit.undo", () => go(true));
  useMenuHandler("dialog.edit.redo", () => go(false));
  useEffect(() => {
    const me = {};
    open.push(me);
    const key = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me || !(e.metaKey || e.ctrlKey) || e.altKey || e.code !== "KeyZ" || isTyping(e.target as Element)) return;
      e.preventDefault();
      e.stopPropagation();
      live.current(!e.shiftKey);
    };
    window.addEventListener("keydown", key, true);
    return () => {
      open.splice(open.indexOf(me), 1);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
}
