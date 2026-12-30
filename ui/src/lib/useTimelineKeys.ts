/** The timeline's keys (the list people see is lib/shortcuts), one listener for all of its steps. */
import { useEffect, useRef } from "react";
import { shotAt } from "./edit";
import { NO_SELECTION_SAY, shotsIn } from "./useEditActions";
import { cutTarget, extendBy, shotSelection, type EditSelection } from "./editSelection";
import { clickedControl, controlKeeps, isTyping } from "./shortcuts";
import { topLayerOpen } from "../ui/layers";
import { nextEdge, signedTimecode } from "./timeline";
import type { Camera, EditRange, Fps, Shot } from "../api/types";
import type { ClipStep } from "./useClipStep";
import type { EditActions } from "./useEditActions";
import type { FadePreviewHook } from "./useFadePreview";
import type { SongMapEditing } from "./useSongMapEditing";
import type { TimelinePlayback } from "./useTimelinePlayback";

const J_BACK_S = 5;
const ZOOM_STEP = 2;

/** What the keys act on, read when one is pressed. */
export interface EditKeys {
  putCamera: (n: number) => void;
  onColour: boolean;
  /** Color: the camera to grade */
  pickCamera: (id: string) => void;
  hasEdit: boolean;
  shots: Shot[];
  editSel: EditSelection | null;
  selectShots: (sel: EditSelection | null) => void;
  toggleView: () => void;
  toggleFx: () => void;
  addClipKey: () => void;
  toggleTab: () => void;
  /** there is music and a camera: the side panel shows */
  panelOn: boolean;
  history: { undoLabel: string | null; redoLabel: string | null; undo: () => void; redo: () => void };
  actions: EditActions;
  target: EditRange | null;
  cameras: Camera[];
  playFrom: (t: number) => void;
  speak: (text: string) => void;
  /** null where the cuts' edges don't move */
  stepCutEdge: ((edge: "start" | "end", dir: 1 | -1) => void) | null;
  clipOpen: boolean;
  moveClip: ClipStep["move"];
  backToClips: () => void;
  togglePhone: () => void;
  toggleSidePanels: () => void;
  galleryOn: boolean;
  addClip: () => void;
  clockFrom: number;
}

interface Inputs {
  map: SongMapEditing;
  /** where the footage starts and ends: ↑ ↓ */
  edges: number[];
  maximised: string | null;
  setMaximised: (id: string | null) => void;
  preview: FadePreviewHook;
  fps: Fps;
  playback: TimelinePlayback;
}

export function useTimelineKeys(editKeys: EditKeys, { map, edges, maximised, setMaximised, preview, fps, playback }: Inputs) {
  const { fit, live, pause, play, playhead, seekTo, speak, stopPreview, toggle, zoomAtPlayhead } = playback;
  const { setSelection } = map;
  /** the Drops panel's keys (Y, N, D on Maybe and Missed one?): set while it is shown, asked before the song map's */
  const dropsKey = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const mapSelected = !!map.selection;
  const keys = useRef({ toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapKey: map.onKey, setSelection, preview, mapSelected, ...editKeys });
  keys.current = { toggle, play, pause, seekTo, zoomAtPlayhead, fit, edges, maximised, mapKey: map.onKey, setSelection, preview, mapSelected, ...editKeys };
  useEffect(() => {
    let swallowSpaceUp = false;
    const onKey = (e: KeyboardEvent, own = false) => {
      if (e.key === "Escape") {
        if (topLayerOpen()) return;
        if (keys.current.preview.playing) keys.current.preview.stop();
        else if (keys.current.maximised) setMaximised(null);
        // an open menu or popover took this Esc on the layer stack and it never gets here; the
        // .popover check is for the drag readout (Esc cancels the drag); a field reverts first. A picked
        // song's bar is a .popover too, but it is part of the selection this clears
        else if (!document.querySelector(".popover:not(.song-bar), .menu") && !isTyping(e.target)) {
          const k = keys.current;
          // with a clip open and nothing selected, Esc goes back to the list
          if (k.clipOpen && !k.editSel && !k.mapSelected) return k.backToClips();
          k.setSelection(null);
          k.selectShots(null);
        }
        return;
      }
      // nothing acts behind an open menu, popover, dialog or tour: a menu keeps arrows, Enter and
      // letters to itself, but ⌘Z, ⌫, ⌥ arrows and Space would otherwise act behind it
      if (topLayerOpen() || (!own && controlKeeps(e))) return;
      const k = keys.current;
      // ⌘Z / ⇧⌘Z: one history, the song map's and the edit's, newest first
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyZ") {
        if (!(e.shiftKey ? k.history.redoLabel : k.history.undoLabel)) return;
        e.preventDefault();
        return e.shiftKey ? k.history.redo() : k.history.undo();
      }
      // the Clips page has no timeline: only its own two keys act there (a card has its own, ClipsGallery)
      if (k.galleryOn) {
        if (e.code !== "KeyC" || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        if (!e.repeat) (e.shiftKey ? k.toggleTab : k.addClip)();
        return;
      }
      if (dropsKey.current?.(e)) return;
      // [ ] with a clip open: its start and end handle, one beat (⇧ one bar), before the song map's previous / next drop
      if (k.clipOpen && !e.altKey && !e.metaKey && !e.ctrlKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        if (e.repeat) return; // one step per press: a held key would make an undo step per repeat
        const n = e.shiftKey ? 4 : 1;
        void (e.code === "BracketLeft" ? k.moveClip("start", -n) : k.moveClip("end", n));
        return;
      }
      // B on Colour is Before (lib/useColourStage), never the song map's
      if (k.onColour && e.code === "KeyB" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) return;
      // song map keys first: ⇧N, ⇧B, ⌥ arrows and ⌘Z come before the modifier returns below.
      // With a clip open none of them act: the songs and drops are the full set's, and aren't on that screen
      if (!k.clipOpen && k.mapKey(e)) return;
      // ⌥← ⌥→ (Cuts, a cut selected): move its end edge one beat
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && k.stepCutEdge && k.editSel?.kind === "shot") {
        e.preventDefault();
        if (!e.repeat) k.stepCutEdge("end", e.key === "ArrowRight" ? 1 : -1);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // F with a clip open: Show phone buttons
      if (k.clipOpen && e.code === "KeyF" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) k.togglePhone();
        return;
      }
      const now = playhead.get();
      const fr = live.current.frame;
      const act = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      if (k.onColour) {
        // Colour: a number is the camera to grade, the cuts are only gone to; the cuts' own keys do nothing here
        if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
          const cam = k.cameras[Number(e.code.slice(5)) - 1];
          return act(() => (cam ? k.pickCamera(cam.id) : k.speak(`There is no camera ${e.code.slice(5)}.`)));
        }
        if (!e.shiftKey && (e.code === "Comma" || e.code === "Period") && k.hasEdit) {
          const to = cutTarget(k.shots, now, e.code === "Period" ? 1 : -1);
          return act(() => to && k.seekTo(to.start));
        }
        if (["KeyP", "KeyA", "Comma", "Period"].includes(e.code) || (e.shiftKey && ["KeyE", "KeyL", "KeyR"].includes(e.code))) return;
      }
      // ⇧\ folds or opens the side panels (\ alone is Zoom to fit)
      if (e.code === "Backslash" && e.shiftKey) return act(() => !e.repeat && k.toggleSidePanels());
      if (k.hasEdit) {
        if (e.code === "KeyP" && !e.shiftKey) return act(() => !e.repeat && k.toggleView());
        if (e.code === "KeyE" && e.shiftKey) return act(() => !e.repeat && k.toggleFx());
        if (e.code === "KeyL" && e.shiftKey) {
          const r = k.target ?? shotAt(k.shots, now);
          return act(() => {
            if (e.repeat) return;
            if (r) k.actions.toggleLockKey({ start: r.start, end: r.end });
            else k.speak("No cut at the playhead.");
          });
        }
        if (e.code === "KeyR" && e.shiftKey)
          return act(() => {
            if (e.repeat) return;
            if (!k.target) return k.speak(NO_SELECTION_SAY);
            const picks = shotsIn(k.shots, k.target);
            if (picks.length > 0 && picks.every((s) => s.locked)) return k.speak("Every cut is locked. Unlock some to re-cut.");
            k.actions.rerollRange(k.target);
          });
        // one save and one undo step a press
        if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) return act(() => !e.repeat && k.putCamera(Number(e.code.slice(5))));
        if (e.code === "KeyA" && !e.shiftKey && k.editSel) return act(() => k.playFrom(k.editSel!.start));
        if (e.code === "Comma" || e.code === "Period") {
          const dir = e.code === "Period" ? 1 : -1;
          if (e.shiftKey) return act(() => k.selectShots(extendBy(k.shots, k.editSel, now, dir)));
          const to = cutTarget(k.shots, now, dir);
          return act(() => {
            if (!to) return;
            k.selectShots(shotSelection(to, k.shots));
            k.seekTo(to.start);
          });
        }
      }
      if (e.code === "KeyC" && !e.shiftKey && k.panelOn && !k.clipOpen) return act(() => !e.repeat && k.addClipKey());
      if (e.code === "KeyC" && e.shiftKey && k.panelOn) return act(() => !e.repeat && k.toggleTab());
      // e.code first for the punctuation keys: their e.key varies with the keyboard layout
      const key = e.code === "Backslash" ? "\\" : e.code === "Equal" ? "=" : e.code === "Minus" ? "-" : e.key;
      switch (key) {
        case " ":
          swallowSpaceUp = true; // a focused button would otherwise activate on keyup
          return act(() => !e.repeat && k.toggle());
        case "ArrowLeft":
          return act(() => k.seekTo(now - (e.shiftKey ? 5 : 1) * fr));
        case "ArrowRight":
          return act(() => k.seekTo(now + (e.shiftKey ? 5 : 1) * fr));
        case "ArrowUp":
        case "ArrowDown": {
          const to = nextEdge(k.edges, now, key === "ArrowDown" ? 1 : -1);
          return act(() => to !== null && k.seekTo(to));
        }
        case "Home":
          return act(() => k.seekTo(e.shiftKey ? 0 : live.current.extent.start));
        case "End":
          return act(() => k.seekTo(e.shiftKey ? live.current.masterDuration : live.current.extent.end));
        case "=":
        case "+":
          return act(() => k.zoomAtPlayhead(ZOOM_STEP));
        case "-":
        case "−":
          return act(() => k.zoomAtPlayhead(1 / ZOOM_STEP));
        case "\\":
          return act(k.fit);
      }
      if (e.shiftKey) return; // ⇧J is the jobs popover
      if (e.code === "KeyK")
        act(() => {
          stopPreview.current(); // whatever plays, K stops it: an intro or outro being checked too
          k.pause();
        });
      else if (e.code === "KeyL") act(k.play);
      else if (e.code === "KeyJ") act(() => k.seekTo(now - J_BACK_S));
      else if (e.code === "KeyT")
        act(() => {
          if (!e.repeat) speak(signedTimecode(now - k.clockFrom, fps));
        });
    };
    // ← → ↑ ↓ are the playhead's, also after a click on a control in a panel or on a handle: the control lets go of
    // the focus and never sees the key. One reached with Tab keeps its arrows, and so does a text field
    const onArrow = (e: KeyboardEvent) => {
      if (!/^Arrow/.test(e.key) || e.metaKey || e.ctrlKey || e.altKey || topLayerOpen() || keys.current.galleryOn || !clickedControl(e.target)) return;
      e.stopPropagation();
      (e.target as HTMLElement).blur();
      onKey(e, true);
    };
    const heard = (e: KeyboardEvent) => onKey(e);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " " && swallowSpaceUp) {
        swallowSpaceUp = false;
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onArrow, true);
    window.addEventListener("keydown", heard);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onArrow, true);
      window.removeEventListener("keydown", heard);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [fps, speak, playhead, live, stopPreview, setMaximised]);
  return dropsKey;
}
