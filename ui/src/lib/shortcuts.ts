import { clipOfPath, STEP_NAMES, stepOfPath, TIMELINE_STEPS, type TimelineStep } from "./timelineStep";

export interface Shortcut {
  keys: string;
  /** short enough for one line on the sheet */
  action: string;
  /** the full wording, when the line is a shortening of it (the sheet's tooltip) */
  hint?: string;
}

/** Keys that work on every screen. */
export const APP_SHORTCUTS: Shortcut[] = [
  { keys: "?", action: "Show this sheet" },
  { keys: "Esc", action: "Close a popover or dialog" },
];

/** Keys that work on every screen of a project (/p/:id/*). */
export const PROJECT_SHORTCUTS: Shortcut[] = [
  { keys: "⌥1", action: "Go to Import" },
  { keys: "⌥2", action: "Go to Sync" },
  { keys: "⌥3", action: "Go to Drops" },
  { keys: "⌥4", action: "Go to Cuts" },
  { keys: "⌥5", action: "Go to Motion" },
  { keys: "⌥6", action: "Go to Color" },
  { keys: "⌥7", action: "Go to Clips" },
  { keys: "⌥8", action: "Go to Export" },
  { keys: "⇧J", action: "Show or hide jobs" },
];

export const HOME_SHORTCUTS: Shortcut[] = [
  { keys: "N", action: "New set" },
  { keys: "E", action: "New event" },
  { keys: "← → ↑ ↓", action: "Move between projects" },
  { keys: "↵", action: "Open the selected project" },
];

export const IMPORT_SHORTCUTS: Shortcut[] = [
  { keys: "⇧A", action: "Add a camera" },
  { keys: "⇧M", action: "Choose music" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo a change", hint: "Undo or redo a name, role, mic, track or moved file" },
  { keys: "⌘↵", action: "Next: Sync" },
];

export const SYNC_SHORTCUTS: Shortcut[] = [
  { keys: "Space", action: "Play or stop" },
  { keys: "↑ ↓", action: "Previous or next recording" },
  { keys: "↵", action: "On a camera's row: go to its panel" },
  { keys: "⇧N", action: "Next one that needs a look" },
  { keys: "⌥← ⌥→", action: "Move the picture 1 frame earlier or later" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo a move" },
  { keys: "⌥⇧← ⌥⇧→", action: "Move it a little earlier or later" },
  { keys: "⌥0", action: "Reset my moves" },
  { keys: "⇧↵", action: "Looks right (in the panel)" },
  { keys: "[ ]", action: "Previous or next spot" },
  { keys: "⇧[ ⇧]", action: "First or last spot" },
  { keys: "⌥[ ⌥]", action: "Previous or next spot that disagrees" },
  { keys: "Z ⇧Z", action: "Span: 4 s, 1 s, ¼ s (in More tools)" },
  { keys: "B", action: "Beats or waveform view (in More tools)" },
  { keys: "M", action: "Line up by hand" },
  { keys: "⌘↵", action: "Next step" },
];

/** The Sets step of an event (lib/useSetsKeys). */
export const SETS_SHORTCUTS: Shortcut[] = [
  { keys: "S", action: "New set at the playhead" },
  { keys: "Space", action: "Play or pause" },
  { keys: "J K L", action: "Back 5 s, pause, play" },
  { keys: "← →", action: "One frame back or forward" },
  { keys: "⇧← ⇧→", action: "5 frames back or forward" },
  { keys: "↑ ↓", action: "Previous or next edge" },
  { keys: "← →", action: "On a set's edge: move it 0.1 s (⇧ 1 s)" },
  { keys: "= −", action: "Zoom in or out" },
  { keys: "\\", action: "Fit the whole night" },
  { keys: "⌫", action: "Delete the open set" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo" },
];

/** The Timeline's keys that work on every step: transport, zoom, undo and ⇧C. */
export const TIMELINE_EVERYWHERE: Shortcut[] = [
  { keys: "Space", action: "Play or pause" },
  { keys: "K", action: "Pause" },
  { keys: "L", action: "Play" },
  { keys: "J", action: "Jump back 5 s" },
  { keys: "← →", action: "Back or forward 1 frame" },
  { keys: "⇧← ⇧→", action: "Back or forward 5 frames" },
  { keys: "↑ ↓", action: "Previous or next coverage edge" },
  { keys: "Home End", action: "First or last camera frame", hint: "First or last camera frame (before and after the music)" },
  { keys: "⇧Home ⇧End", action: "Start or end of the music" },
  { keys: "= −", action: "Zoom in or out around the playhead" },
  { keys: "\\", action: "Zoom to fit" },
  { keys: "G", action: "Snap to the beat, on or off", hint: "While dragging along the timeline: land on a drop, a song's start, a beat or a bar" },
  { keys: "⇧\\", action: "Hide or show the side panels" },
  { keys: "T", action: "Speak the timecode" },
  { keys: "⌘ wheel, pinch", action: "Zoom around the pointer" },
  { keys: "⇧ wheel", action: "Pan" },
  { keys: "↵", action: "Go to a block's start; maximize a camera", hint: "Seek to the focused block's start; maximize or restore the focused camera (Esc restores too)" },
  { keys: ", .", action: "In Songs or Sections: the one before or after", hint: "With a song, section or drop focused on the timeline: go to the one before or after it (↵ selects it)" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo (one history for everything)", hint: "Undo or redo the last change, song map, edit or clips (one history)" },
  { keys: "⇧C", action: "Go to Clips, or back to the step you were on" },
  { keys: "Esc", action: "Cancel a drag, or clear the selection", hint: "Cancel a drag; otherwise clear the song map selection (or the cut selection)" },
];

/** The Drops step: the Drops panel's answers, then the song map's keys. */
export const DROPS_SHORTCUTS: Shortcut[] = [
  { keys: "Y", action: "Yes: it's right, or make it a drop", hint: "Yes, it's right (or make a possible drop a drop)" },
  { keys: "N", action: "Not a drop" },
  { keys: "D", action: "Add a drop at the playhead", hint: "Add a drop at the playhead" },
  { keys: "[ ]", action: "Previous or next drop", hint: "The drop before or after the playhead" },
  { keys: "⌥[ ⌥]", action: "Previous or next possible drop", hint: "From the playhead: the possible drops once every drop is checked, before that the drops' cards" },
  { keys: "⇧N", action: "Next thing to check" },
  { keys: "A", action: "Play from 2 bars before the selection", hint: "Play from 2 bars before the selected drop, boundary or stretch; also the selected cut" },
  { keys: "⌫ Delete", action: "Remove a drop; merge songs at a boundary", hint: "Remove the selected drop; merge songs at the selected boundary" },
  { keys: "⌥← ⌥→", action: "Move the drop or song boundary a bar", hint: "Move the selected drop or song boundary one bar" },
  { keys: "⌥⇧← ⌥⇧→", action: "Move it 8 bars (one phrase)" },
  { keys: "← →", action: "An edge focused: move it a bar (⌥ a beat)", hint: "With a section's edge or the music's start or end focused: move it one bar (⌥ one beat)" },
  { keys: "S", action: "Split the song at the playhead", hint: "Split the song at the playhead (nearest bar line)" },
  { keys: "R", action: "Rename the selected song or section" },
  { keys: "B ⇧B", action: "Move beat 1 a beat later or earlier", hint: "Move beat 1 one beat later or earlier in the selected section, range or stretch" },
];

export const CUTS_SHORTCUTS: Shortcut[] = [
  { keys: "P", action: "Program or Cameras (once there are cuts)" },
  { keys: ", .", action: "Go to the previous or next cut", hint: "Previous or next cut: go there and select that cut" },
  { keys: "⇧, ⇧.", action: "Extend the selection a cut either way", hint: "Extend the cut selection one cut back or forward" },
  { keys: "⇧L", action: "Lock or unlock the selected cuts", hint: "Lock or unlock the selected cuts (with none selected, the cut at the playhead)" },
  { keys: "⇧R", action: "Re-cut the selected cut, range or section" },
  { keys: "1–9", action: "Put that camera on the cut (locks it)", hint: "Put that camera on the cut at the playhead (locks it)" },
  { keys: "⌥← ⌥→", action: "Move the cut's end a beat (locks it)", hint: "Move the selected cut's end one beat (locks it)" },
  { keys: "A", action: "Play from 2 bars before the selected cut" },
];

/** The Motion step: only keys its screen handles (a cut selected is the panel's cut level). */
export const MOTION_SHORTCUTS: Shortcut[] = [
  { keys: "⇧E", action: "Effects in preview on or off" },
  { keys: ", .", action: "Go to the previous or next cut's Motion", hint: "Previous or next cut: go there and edit that cut's Motion" },
  { keys: "⇧, ⇧.", action: "Extend the selection a cut either way", hint: "Extend the cut selection one cut back or forward" },
  { keys: "A", action: "Play from 2 bars before the selected cut" },
  { keys: "⇧L", action: "Lock or unlock the selected cuts", hint: "Lock or unlock the selected cuts (with none selected, the cut at the playhead)" },
  { keys: "P", action: "Program or Cameras (once there are cuts)" },
];

export const COLOUR_SHORTCUTS: Shortcut[] = [
  { keys: "B", action: "Hold: see it as filmed" },
  { keys: "1–9", action: "Grade that camera" },
  { keys: ", .", action: "Go to the previous or next cut" },
];

/** The Clips page: it has no timeline, so none of the timeline's keys act there. */
export const CLIPS_SHORTCUTS: Shortcut[] = [
  { keys: "C", action: "Add a clip", hint: "Pick a drop or a part. On other steps: a clip from what is selected" },
  { keys: "← → ↑ ↓", action: "Move between clips", hint: "On a clip's card: move to the one beside, above or below" },
  { keys: "↵", action: "Open the clip" },
  { keys: "R", action: "Rename the clip" },
  { keys: "⌫ Delete", action: "Delete the clip, or the ones you chose" },
  { keys: "⇧C", action: "Back to the step you were on" },
  { keys: "Esc", action: "Stop choosing clips" },
];

/** The Export page: no timeline either. The arrows are its picture's and its two ends'. */
export const EXPORT_SHORTCUTS: Shortcut[] = [
  { keys: "Space", action: "Play or pause" },
  { keys: "← →", action: "On the set's wave or an end: move it 1 s", hint: "With the wave under the picture, or the start or end, focused: move it one second" },
  { keys: "⇧← ⇧→", action: "The same, 10 s on the wave and 5 s on an end" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo" },
  { keys: "Esc", action: "Stop the start or end you are watching" },
];

/** A clip open: its own keys, then the ones for its cuts. */
export const CLIP_SHORTCUTS: Shortcut[] = [
  { keys: "[ ]", action: "Start a beat earlier, end a beat later" },
  { keys: "⇧[ ⇧]", action: "The same, one bar" },
  { keys: "← →", action: "On a handle: move it a beat (⇧ a bar)", hint: "The clip's start or end handle focused: move it one beat (⇧ one bar)" },
  { keys: "← →", action: "On the frame: move it left or right", hint: "The 9:16 frame on the picture focused: move it left or right" },
  { keys: "F", action: "Show or hide the phone buttons", hint: "Show or hide where the phone's buttons sit (top 14%, bottom 20%)" },
  { keys: ", .", action: "Go to the previous or next cut" },
  { keys: "⇧, ⇧.", action: "Extend the selection a cut either way" },
  { keys: "1–9", action: "Put that camera on the cut (locks it)", hint: "Put that camera on the cut at the playhead (locks it)" },
  { keys: "⌥← ⌥→", action: "Move the cut's end a beat (locks it)", hint: "Move the selected cut's end one beat (locks it)" },
  { keys: "⇧L", action: "Lock or unlock the selected cuts" },
  { keys: "⇧R", action: "Re-cut the selected cuts" },
  { keys: "A", action: "Play from 2 bars before the selected cut" },
  { keys: "⇧E", action: "Effects in preview on or off" },
  { keys: "Esc", action: "Clear the selection, then back to your clips" },
];

/** Every key the Timeline screen handles (each step's and the ones on every step). */
export const TIMELINE_SHORTCUTS: Shortcut[] = [
  ...TIMELINE_EVERYWHERE,
  ...DROPS_SHORTCUTS,
  ...CUTS_SHORTCUTS,
  ...MOTION_SHORTCUTS,
  ...COLOUR_SHORTCUTS,
  ...CLIPS_SHORTCUTS,
  ...CLIP_SHORTCUTS,
  ...EXPORT_SHORTCUTS,
];

const STEP_SHORTCUTS: Record<TimelineStep, Shortcut[]> = { drops: DROPS_SHORTCUTS, cuts: CUTS_SHORTCUTS, motion: MOTION_SHORTCUTS, colour: COLOUR_SHORTCUTS, clips: CLIPS_SHORTCUTS, export: EXPORT_SHORTCUTS };

export interface ShortcutGroup {
  /** "This screen", a Timeline step's name ("Drops"), "Timeline" or "Everywhere". */
  title: string;
  items: Shortcut[];
  /** folded behind "Other steps · Everywhere" (a Timeline step's sheet shows its own keys and the timeline's first) */
  more?: boolean;
}

/**
 * The keys of the screen at `pathname` (left out when it has none), then the ones that work
 * everywhere; project keys only under /p/. On a Timeline step: this step's keys, then the ones on
 * every step ("Timeline"); the other steps' keys and Everywhere come after, folded (`more`). The Clips
 * and Export pages have no timeline, so they list only their own; an open clip has its own list and the timeline's.
 */
export function shortcutGroups(pathname: string): ShortcutGroup[] {
  const step = stepOfPath(pathname);
  const everywhere = pathname.startsWith("/p/") ? [...PROJECT_SHORTCUTS, ...APP_SHORTCUTS] : APP_SHORTCUTS;
  const tail = { title: "Everywhere", items: everywhere };
  const clip = clipOfPath(pathname) !== null;
  if (step === "clips" && !clip) return [{ title: STEP_NAMES.clips, items: CLIPS_SHORTCUTS }, tail];
  if (step === "export") return [{ title: STEP_NAMES.export, items: EXPORT_SHORTCUTS }, tail];
  if (step) {
    const own = clip ? CLIP_SHORTCUTS : STEP_SHORTCUTS[step];
    return [
      ...(own.length ? [{ title: clip ? "This clip" : STEP_NAMES[step], items: own }] : []),
      { title: "Timeline", items: clip ? TIMELINE_EVERYWHERE.filter((s) => !s.action.startsWith("In Songs or Sections")) : TIMELINE_EVERYWHERE },
      ...TIMELINE_STEPS.filter((s) => s !== step && s !== "export" && STEP_SHORTCUTS[s].length > 0).map((s) => ({ title: STEP_NAMES[s], items: STEP_SHORTCUTS[s], more: true })),
      { ...tail, more: true },
    ];
  }
  const own = pathname === "/" ? HOME_SHORTCUTS : pathname.endsWith("/import") ? IMPORT_SHORTCUTS : pathname.endsWith("/sync") ? SYNC_SHORTCUTS : pathname.endsWith("/sets") ? SETS_SHORTCUTS : [];
  return [...(own.length ? [{ title: "This screen", items: own }] : []), tail];
}

/** True when a single-key shortcut must be ignored because the user is typing. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}

/** True in a field that takes words or numbers: Space types there. A slider or a tick box is not one. */
export function textField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "TEXTAREA" || (target instanceof HTMLInputElement && !NOT_TEXT.has(target.type));
}

/** The control a press of the pointer put the focus on, if the focus is still there. */
let clicked: EventTarget | null = null;
if (typeof window !== "undefined") {
  let pressing = false;
  window.addEventListener("pointerdown", () => (pressing = true), true);
  window.addEventListener("focusin", (e) => (clicked = pressing ? e.target : null), true);
  window.addEventListener(
    "pointerup",
    (e) => {
      pressing = false;
      // a click on the control that already had the focus moves no focus, and is a click all the same
      const a = document.activeElement;
      if (a && a !== document.body && e.target instanceof Node && a.contains(e.target)) clicked = a;
    },
    true,
  );
}

/**
 * True when the focused control was clicked, not tabbed to. A clicked control gives the arrow keys back to the
 * timeline (the click was the whole choice); one reached with Tab keeps them, so every control still works by keys.
 * A text field always keeps them: they move its caret.
 */
export function clickedControl(target: EventTarget | null): boolean {
  if (target !== clicked || !(target instanceof HTMLElement) || target === document.body) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return false;
  return !(target instanceof HTMLInputElement) || NOT_TEXT.has(target.type);
}

const NOT_TEXT = new Set(["range", "checkbox", "radio", "button", "submit", "file", "color"]);
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/**
 * True when the focused control keeps this key press. A text field keeps them all. A slider or a tick box keeps only
 * the keys that move it, so ⌘Z still undoes a slider that was just dragged. Space is lib/playKey's.
 */
export function controlKeeps(e: KeyboardEvent): boolean {
  if (!isTyping(e.target)) return false;
  const el = e.target as HTMLElement;
  if (!(el instanceof HTMLInputElement) || !NOT_TEXT.has(el.type)) return true;
  return el.type === "range" ? SLIDER_KEYS.has(e.key) : SLIDER_KEYS.has(e.key) || e.key === " " || e.key === "Enter";
}
