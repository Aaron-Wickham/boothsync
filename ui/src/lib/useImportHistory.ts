/**
 * Undo on Import: the settings its rows save (a room take's tracks), over the same steps as the edit screens'
 * (lib/settingSteps.ts). ⌘Z and ⇧⌘Z, and the menu bar's Undo and Redo, while Import is open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { topLayerOpen } from "../ui/layers";
import { useToast } from "../ui/Toast";
import { useMenuHandler, useMenuState } from "./appMenu";
import { useSettingHistory, type SettingSteps } from "./settingSteps";
import { controlKeeps, isTyping } from "./shortcuts";

export function useImportHistory(projectId: string, readOnly: boolean): { steps: SettingSteps; /** read out after an undo or redo */ said: string } {
  const toast = useToast();
  const [said, setSaid] = useState("");
  const history = useSettingHistory(projectId, (dir, label) => toast(`Couldn't ${dir} “${label}”. Try again.`));
  const { save, change, undoLabel, redoLabel } = history;
  const live = useRef({ history, readOnly });
  live.current = { history, readOnly };

  /** False when there is nothing to take back (or no engine to do it). */
  const step = useCallback((dir: "undo" | "redo") => {
    const { history: h, readOnly: off } = live.current;
    const label = dir === "undo" ? h.undoLabel : h.redoLabel;
    if (off || !label) return false;
    void h[dir]().then((ok) => ok && setSaid(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
    return true;
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.code !== "KeyZ" || topLayerOpen() || controlKeeps(e)) return;
      if (step(e.shiftKey ? "redo" : "undo")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);
  useMenuState("import", { undoLabel, redoLabel });
  // a text field's own while one is being typed in
  const menu = (dir: "undo" | "redo") => () => (isTyping(document.activeElement) ? void document.execCommand(dir) : void step(dir));
  useMenuHandler("edit.undo", menu("undo"));
  useMenuHandler("edit.redo", menu("redo"));

  return { steps: useMemo(() => ({ save, change }), [save, change]), said };
}
