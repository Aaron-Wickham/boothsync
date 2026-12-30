/**
 * Space plays and pauses, wherever the focus is: after a click on a button or a tab, with a menu, a tour card or a
 * dialog open. Only typing in a text field keeps it. Enter presses the focused control instead.
 *
 * What is on screen hands over its own play / pause while it has something to play; the last one to do so has the key
 * (a preview sound over the set, a saved video over the timeline). With nothing to play Space is the browser's.
 */
import { useEffect, useRef } from "react";
import { textField } from "./shortcuts";

type Toggle = { run: () => void };
const players: Toggle[] = [];
/** Space went down here: its key-up would press the focused button */
let took = false;

function onKeyDown(e: KeyboardEvent) {
  if (e.key !== " " && e.code !== "Space") return;
  took = false;
  const top = players[players.length - 1];
  if (!top || e.metaKey || e.ctrlKey || e.altKey || textField(e.target)) return;
  took = true;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!e.repeat) top.run();
}

function onKeyUp(e: KeyboardEvent) {
  if ((e.key !== " " && e.code !== "Space") || !took) return;
  took = false;
  e.preventDefault();
}

// Registered once, at import, before any capture listener a component adds later.
if (typeof window !== "undefined") {
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
}

/** `toggle` has Space while this is mounted; null: nothing to play here now. */
export function usePlayKey(toggle: (() => void) | null): void {
  const live = useRef(toggle);
  live.current = toggle;
  const on = toggle !== null;
  useEffect(() => {
    if (!on) return;
    const me: Toggle = { run: () => live.current?.() };
    players.push(me);
    return () => void players.splice(players.indexOf(me), 1);
  }, [on]);
}
