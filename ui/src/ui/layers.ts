import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * One stack for every overlay (menu, popover, dialog). A single capture-phase window keydown
 * listener closes only the topmost layer on Esc and stops the event there, so screen-level Esc
 * handlers (clear the selection, close the jobs popover) never see an Esc that closed a layer.
 */
interface Layer {
  close: () => void;
  /** a dialog: it has to be answered, so nothing but its own buttons and Esc closes it */
  modal: boolean;
}

const stack: Layer[] = [];
const watchers = new Set<() => void>();
const changed = () => watchers.forEach((w) => w());

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || !stack.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  stack[stack.length - 1].close();
}

// Registered once, at import: it runs before any capture listener a component adds later.
if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown, true);

/** Put a layer on top of the stack; the function it returns takes it off again. */
function push(layer: Layer): () => void {
  stack.push(layer);
  changed();
  return () => {
    const i = stack.indexOf(layer);
    if (i >= 0) stack.splice(i, 1);
    changed();
  };
}

/** A drag in progress is the top layer while it lasts (components/useWindowDrag): Esc calls `cancel`, and the screen's keys wait. */
export const dragLayer = (cancel: () => void): (() => void) => push({ close: cancel, modal: false });

/** While `open`, this overlay is on the stack; Esc calls `onClose` when it is the top layer. `modal`: a dialog (see Layer). */
export function useLayer(open: boolean, onClose: () => void, modal = false): void {
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    if (!open) return;
    return push({ close: () => cb.current(), modal });
  }, [open, modal]);
}

/** How many overlay layers are open (the app bar lets ⌥1–3 through when the only one is the jobs popover). */
export function layerCount(): number {
  return stack.length;
}

/** True while any overlay layer (menu, popover, dialog) is open. */
export function topLayerOpen(): boolean {
  return stack.length > 0;
}

/** A dialog is open: it has to be answered before anything else. */
export function dialogOpen(): boolean {
  return stack.some((l) => l.modal);
}

/** `dialogOpen`, for a component that shows it. */
export function useDialogOpen(): boolean {
  return useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
    dialogOpen,
    () => false,
  );
}

/** Close every menu, popover and tour card, top first, as Esc does. False (and nothing closed) while a dialog is open. */
export function closeLayers(): boolean {
  if (dialogOpen()) return false;
  for (const l of [...stack].reverse()) l.close();
  return true;
}
