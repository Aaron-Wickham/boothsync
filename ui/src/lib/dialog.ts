import { useEffect, useState, type RefObject } from "react";

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]';

/** What Tab can really land on: not a segment that isn't chosen (tabindex -1), nor anything a closed section, a closed <details> or the page's own style hides. */
function stops(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (el.tabIndex < 0 || el.matches(":disabled") || el.closest("[hidden], [inert]")) return false;
    const shut = el.closest("details:not([open])");
    if (shut && el !== shut.querySelector(":scope > summary")) return false;
    return el.checkVisibility?.({ visibilityProperty: true }) ?? true;
  });
}

/**
 * Modal focus handling: focus moves in on mount (unless something inside already has it), Tab stays
 * inside, and focus goes back to whatever had it before when the dialog unmounts.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>) {
  // Read during the first render: an autoFocus field inside the dialog has not stolen focus yet.
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useEffect(() => {
    const root = ref.current;
    if (root && !root.contains(document.activeElement)) stops(root)[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !root) return;
      const items = stops(root);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, [ref, before]);
}
