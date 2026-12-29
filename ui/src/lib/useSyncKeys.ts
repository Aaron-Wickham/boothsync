/** Sync check's keys, while no field, menu or dialog has them. */
import { useEffect, useRef } from "react";
import { isTyping } from "./shortcuts";
import { topLayerOpen } from "../ui/layers";
import { cycleZoom, jumpPoint, nextOutlier } from "./syncReview";
import type { RefObject } from "react";
import type { SyncAudition } from "./useSyncAudition";
import type { useSyncDecisions } from "./useSyncDecisions";
import type { SyncView } from "./useSyncView";

export const MS10 = 0.01;
/** PageUp/PageDown and [ ] step on the time bar (no check points): one engine window step. */
export const TIMEBAR_STEP_S = 30;

/**
 * Where Space means "audition": nothing focused, the table, the check-point strip, the waveform, and
 * the controls marked `data-space="audition"` (nudge, zoom, mark and step buttons, Audition, Loop).
 * Everywhere else (Try again, Undo, Sync again, Continue, dialogs, text fields) Space keeps its own meaning.
 */
const spaceAuditions = (t: EventTarget | null) => {
  if (!(t instanceof Element) || t === document.body || t === document.documentElement) return true;
  if (t.closest("input, textarea, select, summary, .sync-table button")) return false;
  return !!t.closest('.sync-table, .inspector .side-title, [role="listbox"], .waveform, [data-space="audition"]');
};


interface Inputs {
  needsOffset: boolean;
  /** one frame, in seconds */
  frame: number;
  /** the check itself: ⇧↵ counts only in here */
  sectionRef: RefObject<HTMLDivElement | null>;
  view: SyncView;
  audition: SyncAudition;
  decisions: ReturnType<typeof useSyncDecisions>;
}

export function useSyncKeys({ needsOffset, frame, sectionRef, view, audition, decisions }: Inputs) {
  const { lineUpShown, mode, openManual, pickMode, pointIdx, selectPoint, setLineUp, setMasterT, setZoom, silentCamera, wavesShown, windows } = view;
  const { toggleAudition } = audition;
  const { looksRight, nudge, resetNudge, say } = decisions;
  // ---- keys ------------------------------------------------------------------
  const keys = useRef({ mode, pickMode, selectPoint, nudge, resetNudge, looksRight, toggleAudition, openManual, pointIdx, windows, lineUpShown, leaveLineUp: needsOffset ? null : () => setLineUp(false), wavesShown, canListen: !silentCamera && !needsOffset, say });
  keys.current = { mode, pickMode, selectPoint, nudge, resetNudge, looksRight, toggleAudition, openManual, pointIdx, windows, lineUpShown, leaveLineUp: needsOffset ? null : () => setLineUp(false), wavesShown, canListen: !silentCamera && !needsOffset, say };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent) => {
      // nothing acts behind an open menu, popover, dialog or tour (Esc is the layer stack's)
      if (topLayerOpen() || isTyping(e.target)) return;
      const k = keys.current;
      const noMods = !e.metaKey && !e.ctrlKey;
      if (noMods && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        const dir = e.code === "BracketRight" ? 1 : -1;
        const ws = k.windows;
        if (!ws.length) {
          if (!e.altKey) setMasterT((t) => Math.max(0, t + dir * TIMEBAR_STEP_S));
        } else if (e.shiftKey) k.selectPoint(jumpPoint(ws, dir > 0 ? "last" : "first"));
        else if (e.altKey) {
          const i = nextOutlier(ws, k.pointIdx, dir);
          if (i >= 0) k.selectPoint(i);
        } else k.selectPoint(Math.max(0, Math.min(ws.length - 1, k.pointIdx + dir)));
        return;
      }
      if (e.altKey && noMods) {
        const nudgeKey = e.key === "ArrowRight" || e.key === "ArrowLeft" || e.code === "Digit0";
        if (nudgeKey && k.lineUpShown) {
          // the flow sets the offset; a nudge would move the old fit underneath it
          e.preventDefault();
          k.say("Moving is off while lining up by hand.");
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const sign = e.key === "ArrowRight" ? 1 : -1;
          k.nudge(sign * (e.shiftKey ? MS10 : frame));
        } else if (e.code === "Digit0") {
          e.preventDefault();
          k.resetNudge();
        }
        return;
      }
      if (!noMods || e.altKey) return;
      if (e.key === "Escape" && k.lineUpShown && k.leaveLineUp) {
        // M opened it; Esc is its Back
        e.preventDefault();
        k.leaveLineUp();
      } else if (e.key === "Enter" && e.shiftKey) {
        // only where he is looking: a stray ⇧↵ in the table must not accept a row
        if (e.target instanceof Element && sectionRef.current?.contains(e.target)) {
          e.preventDefault();
          // Accept is hidden while lining up by hand: ⇧↵ must not accept the fit behind it
          // (a silent camera or one that must be lined up has no listening to go back to)
          if (k.lineUpShown) k.say(k.canListen ? "Go back first, then press Looks right." : "Press These line up when both are on the same moment.");
          else k.looksRight();
        }
      } else if (e.key === " " && spaceAuditions(e.target)) {
        // also on a just-clicked nudge button or the strip: Space means listen, never "press again"
        e.preventDefault();
        swallowSpaceUp = true;
        k.toggleAudition();
      } else if (e.code === "KeyZ" && k.wavesShown) {
        e.preventDefault();
        setZoom((z) => cycleZoom(z, e.shiftKey ? -1 : 1));
      } else if (e.code === "KeyB" && !e.shiftKey && k.wavesShown) {
        e.preventDefault();
        k.pickMode(k.mode === "beats" ? "waveform" : "beats");
      } else if (e.code === "KeyM" && !e.shiftKey) {
        e.preventDefault();
        k.openManual();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && swallowSpaceUp) {
        swallowSpaceUp = false;
        e.preventDefault(); // a focused button would otherwise activate on keyup
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [frame, setMasterT, setZoom, sectionRef]);
}
