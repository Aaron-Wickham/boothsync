/**
 * The desktop app's menu bar, page side (desktop/src/menu.js is the other side). The menu sends an
 * action id here; most press the key the screens already answer (one way to do each thing), the
 * rest are done here or by the screen that registered them (useMenuHandler). The page reports what
 * is open and selected (useMenuState), and the menu greys out what doesn't apply and names Undo.
 * In a browser (no window.boothsync) all of this is inert.
 */
import { useEffect, useRef } from "react";
import { desktop } from "./desktop";

/** What the menu needs to know. Each screen reports its part; they are merged. */
export interface MenuState {
  projectId?: string | null;
  projectName?: string | null;
  /** the project is a whole event (steps: Import, Sync, Sets) */
  event?: boolean;
  /** import | sync | sets | drops | cuts | motion | export | clips | home | settings */
  screen?: string | null;
  hasEdit?: boolean;
  /** drop | possible | song | boundary | part | range | unsure | contested | cut | null */
  selection?: string | null;
  cameras?: number;
  /** in camera order: Timeline › Camera lists them */
  cameraNames?: string[];
  undoLabel?: string | null;
  redoLabel?: string | null;
  showSuggested?: boolean;
  showWarnings?: boolean;
  program?: boolean;
  effects?: boolean;
  tour?: string | null;
  /** a dialog is open: the menu greys out what the page would do until it is answered */
  dialog?: boolean;
  /** All Projects: what is on the list (ids and names), so Open Recent is read again when one is removed or renamed */
  projects?: string;
}

const parts = new Map<string, MenuState>();
let timer: ReturnType<typeof setTimeout> | null = null;
let last = "";

function publish() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const merged = Object.assign({}, ...parts.values()) as MenuState;
    const json = JSON.stringify(merged);
    if (json === last) return;
    last = json;
    desktop()?.setMenuState?.(merged);
  }, 50);
}

/** Report `state` (this screen's part) while mounted. */
export function useMenuState(key: string, state: MenuState) {
  const json = JSON.stringify(state);
  useEffect(() => {
    if (!desktop()) return;
    parts.set(key, JSON.parse(json) as MenuState);
    publish();
  }, [key, json]);
  useEffect(
    () => () => {
      parts.delete(key);
      publish();
    },
    [key],
  );
}

/** by action; the one mounted last has it */
const handlers = new Map<string, ((arg?: string) => boolean)[]>();

/** Run `fn` for menu action `id` while mounted (the screen that owns the action); null while it can't be done. */
export function useMenuHandler(id: string, fn: ((arg?: string) => void) | null) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!desktop()) return;
    const run = (arg?: string) => {
      ref.current?.(arg);
      return !!ref.current;
    };
    handlers.set(id, [...(handlers.get(id) ?? []), run]);
    return () => void handlers.set(id, (handlers.get(id) ?? []).filter((x) => x !== run));
  }, [id]);
}

export function handlerFor(id: string): ((arg?: string) => boolean) | undefined {
  return handlers.get(id)?.at(-1);
}

/**
 * What the menu asks a screen to do that has no key: the screen that owns it registers it with
 * `useMenuHandler(SCREEN_ACTIONS.x, fn)` and the menu calls that (audit U13). The menu used to find a
 * button by its words and click it, which broke without a sound whenever the words changed ("Watch
 * every drop" became "Play through" and the menu item did nothing).
 */
export const SCREEN_ACTIONS = {
  /** Cuts: re-cut every unlocked cut */
  rerollAll: "cuts.rerollAll",
  /** Cuts: put a camera (its number is the argument) on the cut at the playhead, for the ones without a key */
  putCamera: "cuts.putCamera",
  /** Drops: play every drop, one after another */
  watchAll: "drops.watchAll",
  /** Import: open the tracklist for editing (its text field) */
  editTracklist: "import.editTracklist",
} as const;
export type ScreenAction = (typeof SCREEN_ACTIONS)[keyof typeof SCREEN_ACTIONS];

/**
 * Until a screen registers its action: the button to press instead, by the start of its text, and the
 * file that draws it. appMenu.test reads that file and fails when the words are no longer in it, so a
 * renamed button can't quietly break its menu item again.
 */
export const BUTTON_FALLBACKS: Partial<Record<ScreenAction, { label: string; source: string }>> = {
  "cuts.rerollAll": { label: "Re-cut all", source: "components/cuts/levels.tsx" },
  "drops.watchAll": { label: "Play through", source: "components/DropsPanel.tsx" },
};

/** An enabled button on screen by the start of its text (leading symbols aside), or null. */
export function buttonByLabel(start: string): HTMLButtonElement | null {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => !b.disabled && b.textContent?.replace(/^[^A-Za-z]+/, "").trim().startsWith(start)) ?? null;
}

/** Do a screen's action: its registered handler, else its fallback button. False when neither is there, or it can't be done yet. */
export function runScreenAction(id: ScreenAction, arg?: string): boolean {
  const own = handlers.get(id)?.at(-1);
  if (own) return own(arg);
  const fb = BUTTON_FALLBACKS[id];
  const btn = fb ? buttonByLabel(fb.label) : null;
  btn?.click();
  return !!btn;
}

interface KeySpec {
  key: string;
  code: string;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

/** Press a key the screens answer, as if typed: focus leaves a text field first (a menu choice isn't typing). */
export function pressKey(k: KeySpec) {
  const active = document.activeElement as HTMLElement | null;
  if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) active.blur();
  const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: k.key, code: k.code, shiftKey: !!k.shift, altKey: !!k.alt, metaKey: !!k.meta, bubbles: true, cancelable: true }),
  );
}

const K = (key: string, code: string, mods: Partial<KeySpec> = {}): KeySpec => ({ key, code, ...mods });

/** Cameras 1 to 9 have a key; the ones after are chosen by `SCREEN_ACTIONS.putCamera` (desktop/src/menu.js shows the keys). */
export const CAMERA_KEYS = 9;

/** Menu actions that are a key the screens already answer: id -> (key, the step it belongs to, if any). */
export const KEY_ACTIONS: Record<string, { key: KeySpec; step?: string }> = {
  "view.program": { key: K("p", "KeyP") },
  "view.effects": { key: K("E", "KeyE", { shift: true }) },
  "view.zoomIn": { key: K("=", "Equal") },
  "view.zoomOut": { key: K("-", "Minus") },
  "view.zoomFit": { key: K("\\", "Backslash") },
  "view.jobs": { key: K("J", "KeyJ", { shift: true }) },
  "go.check": { key: K("N", "KeyN", { shift: true }) },
  "go.prevDrop": { key: K("[", "BracketLeft") },
  "go.nextDrop": { key: K("]", "BracketRight") },
  "go.prevMaybe": { key: K("[", "BracketLeft", { alt: true }) },
  "go.nextMaybe": { key: K("]", "BracketRight", { alt: true }) },
  "go.prevCut": { key: K(",", "Comma") },
  "go.nextCut": { key: K(".", "Period") },
  "play.toggle": { key: K(" ", "Space") },
  "play.preroll": { key: K("a", "KeyA") },
  "play.back5": { key: K("j", "KeyJ") },
  "play.frameBack": { key: K("ArrowLeft", "ArrowLeft") },
  "play.frameFwd": { key: K("ArrowRight", "ArrowRight") },
  "play.start": { key: K("Home", "Home", { shift: true }) },
  "play.end": { key: K("End", "End", { shift: true }) },
  "play.timecode": { key: K("t", "KeyT") },
  "tl.confirm": { key: K("y", "KeyY"), step: "drops" },
  "tl.notDrop": { key: K("n", "KeyN"), step: "drops" },
  "tl.addDrop": { key: K("d", "KeyD"), step: "drops" },
  "tl.removeDrop": { key: K("Backspace", "Backspace") },
  "tl.split": { key: K("s", "KeyS") },
  "tl.rename": { key: K("r", "KeyR") },
  "tl.lock": { key: K("L", "KeyL", { shift: true }) },
  "tl.reroll": { key: K("R", "KeyR", { shift: true }) },
  "tl.addClip": { key: K("c", "KeyC") },
  "help.shortcuts": { key: K("?", "Slash", { shift: true }) },
  ...Object.fromEntries(Array.from({ length: CAMERA_KEYS }, (_, i) => [`tl.camera${i + 1}`, { key: K(String(i + 1), `Digit${i + 1}`), step: "cuts" }])),
};
