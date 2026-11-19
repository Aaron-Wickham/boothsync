import { STEP_NAMES, stepOfPath, TIMELINE_STEPS, type TimelineStep } from "./timelineStep";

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
  { keys: "⌥6", action: "Go to Export" },
  { keys: "⌥7", action: "Go to Clips" },
  { keys: "⇧J", action: "Show or hide jobs" },
];

export const HOME_SHORTCUTS: Shortcut[] = [
  { keys: "N", action: "New project" },
  { keys: "↑ ↓", action: "Move the selection" },
  { keys: "↵", action: "Open the selected project" },
];

export const IMPORT_SHORTCUTS: Shortcut[] = [
  { keys: "⇧A", action: "Add a camera" },
  { keys: "⇧M", action: "Choose master audio" },
  { keys: "⌘↵", action: "Continue to Sync" },
  { keys: "✎", action: "Rename a camera" },
];

export const SYNC_SHORTCUTS: Shortcut[] = [
  { keys: "↑ ↓", action: "Previous or next recording" },
  { keys: "⇧N", action: "Next recording needing attention" },
  { keys: "[ ]", action: "Previous or next spot" },
  { keys: "⇧[ ⇧]", action: "First or last spot" },
  { keys: "⌥[ ⌥]", action: "Previous or next spot that disagrees" },
  { keys: "Z ⇧Z", action: "Span: 4 s, 1 s, ¼ s" },
  { keys: "B", action: "Beats or waveform view" },
  { keys: "Space", action: "Play or stop" },
  { keys: "⌥← ⌥→", action: "Move the camera 1 frame earlier or later" },
  { keys: "⌥⇧← ⌥⇧→", action: "Move it a little earlier or later" },
  { keys: "⌥0", action: "Reset my moves" },
  { keys: "⇧↵", action: "Accept as synced (in the panel)" },
  { keys: "M", action: "Line up by hand" },
  { keys: "⌘↵", action: "Continue to Drops" },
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
  { keys: "Home End", action: "First or last camera frame", hint: "First or last camera frame (before and after the master)" },
  { keys: "⇧Home ⇧End", action: "Master start or end" },
  { keys: "= −", action: "Zoom in or out around the playhead" },
  { keys: "\\", action: "Zoom to fit" },
  { keys: "⇧\\", action: "Hide or show the side panels" },
  { keys: "T", action: "Speak the timecode" },
  { keys: "⌘ wheel, pinch", action: "Zoom around the pointer" },
  { keys: "⇧ wheel", action: "Pan" },
  { keys: "↵", action: "Go to a block's start; maximise a camera", hint: "Seek to the focused block's start; maximise or restore the focused camera (Esc restores too)" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo (one history for everything)", hint: "Undo or redo the last change, song map, edit or clips (one history)" },
  { keys: "⇧C", action: "Go to Clips, or back to the step you were on" },
  { keys: "Esc", action: "Cancel a drag, or clear the selection", hint: "Cancel a drag; otherwise clear the song map selection (or the cut selection)" },
];

/** The Drops step: the Drops panel's answers, then the song map's keys. */
export const DROPS_SHORTCUTS: Shortcut[] = [
  { keys: "Y", action: "Yes: it's right, or make it a drop", hint: "Yes (Found: it's right; Maybe: make it a drop)" },
  { keys: "N", action: "Not a drop (Maybe)" },
  { keys: "D", action: "Add a drop at the playhead", hint: "Add a drop at the playhead (Missed one?: always; Maybe: make it a drop)" },
  { keys: "[ ]", action: "Previous or next drop" },
  { keys: "⌥[ ⌥]", action: "Previous or next maybe (possible drop)" },
  { keys: "⇧N", action: "Next thing to check in the song map" },
  { keys: "A", action: "Play from 2 bars before the selection", hint: "Play from 2 bars before the selected drop, boundary or stretch; also the selected cut" },
  { keys: "⌫ Delete", action: "Remove a drop; merge songs at a boundary", hint: "Remove the selected drop; merge songs at the selected boundary" },
  { keys: "⌥← ⌥→", action: "Move the drop or song boundary a bar", hint: "Move the selected drop or song boundary one bar" },
  { keys: "⌥⇧← ⌥⇧→", action: "Move it 8 bars (one phrase)" },
  { keys: "S", action: "Split the song at the playhead", hint: "Split the song at the playhead (nearest bar line)" },
  { keys: "R", action: "Rename the selected song or part" },
  { keys: "B ⇧B", action: "Move beat 1 a beat later or earlier", hint: "Move beat 1 one beat later or earlier in the selected part, range or stretch" },
];

export const CUTS_SHORTCUTS: Shortcut[] = [
  { keys: "P", action: "Program or Cameras (once there is an edit)" },
  { keys: ", .", action: "Go to the previous or next cut", hint: "Previous or next cut: go there and select that cut" },
  { keys: "⇧, ⇧.", action: "Extend the selection a cut either way", hint: "Extend the cut selection one cut back or forward" },
  { keys: "⇧L", action: "Lock or unlock the selected cuts", hint: "Lock or unlock the selected cuts (with none selected, the cut at the playhead)" },
  { keys: "⇧R", action: "Re-roll the selected cut, range or part" },
  { keys: "1–6", action: "Put that camera on the cut (locks it)", hint: "Put that camera on the cut at the playhead (locks it)" },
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
  { keys: "P", action: "Program or Cameras (once there is an edit)" },
];

export const CLIPS_SHORTCUTS: Shortcut[] = [
  { keys: "C", action: "Add a clip from the selection", hint: "Add a clip from the selected drop, part, map range or cut range" },
  { keys: "↑ ↓ ↵ R ⌫", action: "Clips list: move, jump, rename, delete", hint: "In the Clips list: move, jump to, rename, delete" },
  { keys: "[ ]", action: "Clip start a beat earlier, end a beat later", hint: "A clip open: its start one beat earlier, its end one beat later" },
  { keys: "⇧[ ⇧]", action: "A clip open: the same, one bar" },
  { keys: "← →", action: "Move a clip handle a beat (⇧ a bar)", hint: "A clip handle focused: move it one beat (⇧ one bar)" },
  { keys: "Esc", action: "Back to the clip list", hint: "A clip open, nothing selected: back to the clip list" },
  { keys: "F", action: "Show or hide the phone buttons", hint: "A clip open: show or hide the phone buttons (top 14%, bottom 20%)" },
];

/** Every key the Timeline screen handles (each step's and the ones on every step). */
export const TIMELINE_SHORTCUTS: Shortcut[] = [
  ...TIMELINE_EVERYWHERE,
  ...DROPS_SHORTCUTS,
  ...CUTS_SHORTCUTS,
  ...MOTION_SHORTCUTS,
  ...CLIPS_SHORTCUTS,
];

const STEP_SHORTCUTS: Record<TimelineStep, Shortcut[]> = { drops: DROPS_SHORTCUTS, cuts: CUTS_SHORTCUTS, motion: MOTION_SHORTCUTS, export: [], clips: CLIPS_SHORTCUTS };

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
 * every step ("Timeline"); the other steps' keys and Everywhere come after, folded (`more`).
 */
export function shortcutGroups(pathname: string): ShortcutGroup[] {
  const step = stepOfPath(pathname);
  const everywhere = pathname.startsWith("/p/") ? [...PROJECT_SHORTCUTS, ...APP_SHORTCUTS] : APP_SHORTCUTS;
  const tail = { title: "Everywhere", items: everywhere };
  if (step) {
    const own = STEP_SHORTCUTS[step];
    return [
      ...(own.length ? [{ title: STEP_NAMES[step], items: own }] : []),
      { title: "Timeline", items: TIMELINE_EVERYWHERE },
      ...TIMELINE_STEPS.filter((s) => s !== step && STEP_SHORTCUTS[s].length > 0).map((s) => ({ title: STEP_NAMES[s], items: STEP_SHORTCUTS[s], more: true })),
      { ...tail, more: true },
    ];
  }
  const own = pathname === "/" ? HOME_SHORTCUTS : pathname.endsWith("/import") ? IMPORT_SHORTCUTS : pathname.endsWith("/sync") ? SYNC_SHORTCUTS : [];
  return [...(own.length ? [{ title: "This screen", items: own }] : []), tail];
}

/** True when a single-key shortcut must be ignored because the user is typing. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}
