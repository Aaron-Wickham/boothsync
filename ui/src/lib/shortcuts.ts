export interface Shortcut {
  keys: string;
  action: string;
}

export const GLOBAL_SHORTCUTS: Shortcut[] = [
  { keys: "⌥1", action: "Go to Import" },
  { keys: "⌥2", action: "Go to Sync review" },
  { keys: "⌥3", action: "Go to Timeline" },
  { keys: "⇧J", action: "Show or hide jobs" },
  { keys: "?", action: "Show this sheet" },
  { keys: "Esc", action: "Close a popover or dialog" },
];

export const HOME_SHORTCUTS: Shortcut[] = [
  { keys: "N", action: "New project" },
  { keys: "↑ ↓", action: "Move the selection" },
  { keys: "↵", action: "Open the selected project" },
];

export const IMPORT_SHORTCUTS: Shortcut[] = [
  { keys: "⇧A", action: "Add a camera" },
  { keys: "⇧M", action: "Choose master audio" },
  { keys: "⌘↵", action: "Continue to sync review" },
  { keys: "↵", action: "Edit the focused camera name" },
];

export const SYNC_SHORTCUTS: Shortcut[] = [
  { keys: "↑ ↓", action: "Previous or next recording" },
  { keys: "⇧N", action: "Next recording needing attention" },
  { keys: "[ ]", action: "Previous or next check point" },
  { keys: "⇧[ ⇧]", action: "First or last check point" },
  { keys: "⌥[ ⌥]", action: "Previous or next outlier" },
  { keys: "Z ⇧Z", action: "Zoom the window: 4 s, 1 s, 250 ms" },
  { keys: "B", action: "Beats or waveform view" },
  { keys: "Space", action: "Audition or stop" },
  { keys: "⌥← ⌥→", action: "Nudge 1 frame back or forward" },
  { keys: "⌥⇧← ⌥⇧→", action: "Nudge 10 ms back or forward" },
  { keys: "⌥0", action: "Reset nudge" },
  { keys: "⇧↵", action: "Accept as synced (focus in the inspector)" },
  { keys: "M", action: "Set offset by hand" },
  { keys: "⌘↵", action: "Continue to timeline" },
];

export const TIMELINE_SHORTCUTS: Shortcut[] = [
  { keys: "Space", action: "Play or pause" },
  { keys: "K", action: "Pause" },
  { keys: "L", action: "Play" },
  { keys: "J", action: "Jump back 5 s" },
  { keys: "← →", action: "Back or forward 1 frame" },
  { keys: "⇧← ⇧→", action: "Back or forward 5 frames" },
  { keys: "↑ ↓", action: "Previous or next coverage edge" },
  { keys: "Home End", action: "First or last camera frame (before and after the master)" },
  { keys: "⇧Home ⇧End", action: "Master start or end" },
  { keys: "= −", action: "Zoom in or out around the playhead" },
  { keys: "\\", action: "Zoom to fit" },
  { keys: "T", action: "Speak the timecode" },
  { keys: "⌘ wheel, pinch", action: "Zoom around the pointer" },
  { keys: "⇧ wheel", action: "Pan" },
  { keys: "↵", action: "Seek to the focused block's start; maximise or restore the focused camera (Esc restores too)" },
  { keys: "[ ]", action: "Previous or next drop" },
  { keys: "⌥[ ⌥]", action: "Previous or next possible drop" },
  { keys: "⇧N", action: "Next thing to check in the song map" },
  { keys: "A", action: "Play from 2 bars before the selected drop, boundary or stretch; also the selected shot" },
  { keys: "D", action: "Drop at the playhead (nearest bar line); with a possible drop selected, make it a drop" },
  { keys: "⌫ Delete", action: "Remove the selected drop; merge songs at the selected boundary" },
  { keys: "⌥← ⌥→", action: "Move the selected drop or song boundary one bar" },
  { keys: "⌥⇧← ⌥⇧→", action: "Move it 8 bars (one phrase)" },
  { keys: "S", action: "Split the song at the playhead (nearest bar line)" },
  { keys: "R", action: "Rename the selected song or part" },
  { keys: "B ⇧B", action: "Move beat 1 one beat later or earlier in the selected part, range or stretch" },
  { keys: "⌘Z ⇧⌘Z", action: "Undo or redo the last change, song map, edit or clips (one history)" },
  { keys: "P", action: "Program or Cameras (once there is an edit)" },
  { keys: "⇧E", action: "Effects in preview on or off" },
  { keys: "C", action: "Add a clip from the selected drop, part, map range or shot range" },
  { keys: "⇧C", action: "Show the Clips tab, or back to the Edit tab" },
  { keys: "↑ ↓ ↵ R ⌫", action: "In the Clips list: move, jump to, rename, delete" },
  { keys: ", .", action: "Previous or next cut: go there and select that shot" },
  { keys: "⇧, ⇧.", action: "Extend the shot selection one shot back or forward" },
  { keys: "⇧L", action: "Lock or unlock the selected shots (with none selected, the shot at the playhead)" },
  { keys: "⇧R", action: "Re-roll the selected shot, range or part" },
  { keys: "1–6", action: "Put that camera on the shot at the playhead (locks it)" },
  { keys: "Esc", action: "Cancel a drag; otherwise clear the song map selection (or the shot selection)" },
];

/** Keys of the screen at `pathname`, then the global ones. Later screens register theirs here. */
export function shortcutsFor(pathname: string): Shortcut[] {
  const own =
    pathname === "/" ? HOME_SHORTCUTS : pathname.endsWith("/import") ? IMPORT_SHORTCUTS : pathname.endsWith("/sync") ? SYNC_SHORTCUTS : pathname.endsWith("/timeline") ? TIMELINE_SHORTCUTS : [];
  return [...own, ...GLOBAL_SHORTCUTS];
}

/** True when a single-key shortcut must be ignored because the user is typing. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
}

/** True while a modal dialog is on screen: global keys (except Esc) must not act behind it. */
export function modalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * True while a menu is open. A menu keeps arrows, Enter, Space and letters to itself; a screen also
 * ignores the keys that get past it (⌘Z, Backspace, ⌥ arrows). Popovers are not menus: the jobs
 * popover is non-modal, and the screen's keys still work beside it.
 */
export function menuOpen(): boolean {
  return document.querySelector('[role="menu"]') !== null;
}
