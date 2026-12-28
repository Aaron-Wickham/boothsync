/**
 * Undo on Import: what its rows save (names, roles, how a camera is held, which mics are the room sound, a take's tracks,
 * a file moved to another camera) and what is added or removed (lib/takeOut.ts), over the same steps as the edit screens' (lib/settingSteps.ts). The steps are kept by
 * the project's shell, so they are still there after a visit to another screen, until another project opens. ⌘Z and ⇧⌘Z,
 * and the menu bar's Undo and Redo, work while Import is open.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { topLayerOpen } from "../ui/layers";
import { useToast } from "../ui/Toast";
import { useMenuHandler, useMenuState } from "./appMenu";
import { couldnt, useSettingHistory, type SettingHistory, type SettingSteps } from "./settingSteps";
import { controlKeeps, isTyping } from "./shortcuts";

export const ImportHistoryContext = createContext<SettingHistory | null>(null);

/** Import's steps, for the one who outlives the screen (ProjectShell). */
export function useKeptImportHistory(projectId: string): SettingHistory {
  const toast = useToast();
  // the toast of what was just removed: its Undo is that step's, so it goes as soon as another is on top
  const shown = useRef<{ at: number; dismiss: () => void } | null>(null);
  const history = useSettingHistory(
    projectId,
    (dir, label, gone) => toast(couldnt(dir, label, gone)),
    (words, at) => {
      shown.current?.dismiss();
      shown.current = { at, dismiss: toast(words, { action: { label: "Undo", onClick: () => void (live.current.undoAt === at && live.current.undo()) } }) };
    },
  );
  const live = useRef(history);
  live.current = history;
  useEffect(() => {
    if (!shown.current || shown.current.at === history.undoAt) return;
    shown.current.dismiss();
    shown.current = null;
  }, [history.undoAt]);
  return history;
}

export function useImportHistory(readOnly: boolean): { steps: SettingSteps; /** read out after an undo or redo */ said: string } {
  const [said, setSaid] = useState("");
  const history = useContext(ImportHistoryContext);
  if (!history) throw new Error("useImportHistory must be used inside ProjectShell");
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
