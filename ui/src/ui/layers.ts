import { useEffect, useRef } from "react";

/**
 * One stack for every overlay (menu, popover, dialog). A single capture-phase window keydown
 * listener closes only the topmost layer on Esc and stops the event there, so screen-level Esc
 * handlers (clear the selection, close the jobs popover) never see an Esc that closed a layer.
 */
interface Layer {
  close: () => void;
}

const stack: Layer[] = [];

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || !stack.length) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  stack[stack.length - 1].close();
}

// Registered once, at import: it runs before any capture listener a component adds later.
if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown, true);

/** While `open`, this overlay is on the stack; Esc calls `onClose` when it is the top layer. */
export function useLayer(open: boolean, onClose: () => void): void {
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => {
    if (!open) return;
    const layer: Layer = { close: () => cb.current() };
    stack.push(layer);
    return () => {
      const i = stack.indexOf(layer);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [open]);
}

/** How many overlay layers are open (the app bar lets ⌥1–3 through when the only one is the jobs popover). */
export function layerCount(): number {
  return stack.length;
}

/** True while any overlay layer (menu, popover, dialog) is open. */
export function topLayerOpen(): boolean {
  return stack.length > 0;
}
