/**
 * The open project's name shows whole in the app bar, however long it is: on two lines as designed; then in small
 * type; then the steps give up their icons; and past that the bar itself is as tall as the name needs.
 * CSS does each (`.app-bar[data-name]`, `--appbar-h`); this only measures.
 */
import { useLayoutEffect, type RefObject } from "react";

/** two lines of the name as designed (px) */
const TWO_LINES = 32;
/** what the bar has for the name without growing (tokens.css --appbar-h, less 2px at the top and bottom) */
const ROOM = 44;
const PAD = 8;

function clear(bar: HTMLElement) {
  delete bar.dataset.name;
  document.documentElement.style.removeProperty("--appbar-h");
}

export function fitProjectName(bar: HTMLElement, name: HTMLElement) {
  clear(bar);
  if (name.offsetHeight <= TWO_LINES) return;
  bar.dataset.name = "long";
  if (name.offsetHeight <= ROOM) return;
  bar.dataset.name = "longest";
  const h = name.offsetHeight;
  if (h > ROOM) document.documentElement.style.setProperty("--appbar-h", `${h + PAD}px`);
}

/** Keeps the name fitted as the window, the name or what sits at the bar's right changes. */
export function useFitProjectName(button: RefObject<HTMLElement | null>, text: string) {
  useLayoutEffect(() => {
    const bar = button.current?.closest<HTMLElement>(".app-bar");
    const name = button.current?.querySelector<HTMLElement>(".project-name");
    if (!bar || !name) return;
    const right = bar.querySelector<HTMLElement>(".app-bar-right");
    let was = "";
    const fit = () => {
      // the bar's own new height is not news: only a new width is
      const now = `${bar.clientWidth} ${right?.offsetWidth ?? 0}`;
      if (now === was) return;
      was = now;
      fitProjectName(bar, name);
    };
    fit();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    ro?.observe(bar);
    if (right) ro?.observe(right);
    return () => {
      ro?.disconnect();
      clear(bar);
    };
  }, [button, text]);
}
