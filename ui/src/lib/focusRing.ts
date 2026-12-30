/**
 * When the focus ring shows: from a Tab, or arrow keys that move the focus, until the next press of the pointer
 * (`data-keys` on the page, styles/app.css). The browser alone also draws it on a clicked control once any key is
 * pressed, so playing with Space or a shortcut left a ring on the last button.
 */
const MOVES = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

export function watchFocusRing(): () => void {
  const page = document.documentElement;
  let moving = false;
  const down = (e: KeyboardEvent) => {
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) page.setAttribute("data-keys", "");
    moving = MOVES.has(e.key);
  };
  const up = () => void (moving = false);
  const focus = () => void (moving && page.setAttribute("data-keys", ""));
  const press = () => {
    moving = false;
    page.removeAttribute("data-keys");
  };
  const on: [string, EventListener][] = [["keydown", down as EventListener], ["keyup", up], ["focusin", focus], ["pointerdown", press]];
  for (const [name, fn] of on) window.addEventListener(name, fn, true);
  return () => on.forEach(([name, fn]) => window.removeEventListener(name, fn, true));
}
