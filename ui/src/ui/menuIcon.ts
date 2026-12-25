/**
 * The icon a menu item gets from its words, so every menu in the app carries the same icons without each list
 * naming them: "Delete song" a bin, "Split here" the split, "Show in Finder" an open folder. Items that match
 * nothing (a camera, a song's name) stay as they are.
 */
import type { IconName } from "./Icon";

const RULES: [RegExp, IconName][] = [
  [/^(delete|remove|clear|free)\b/i, "delete"],
  [/^split\b/i, "split"],
  [/^merge\b/i, "merge"],
  [/^rename\b/i, "rename"],
  [/^(re-?cut|try another)\b/i, "reroll"],
  [/^(re-?run|sync all again|read .* again|try again)\b/i, "rerun"],
  [/^undo\b/i, "undo"],
  [/^redo\b/i, "redo"],
  [/^(reset|back to what)\b/i, "reset"],
  [/^unlock\b/i, "unlock"],
  [/^lock\b/i, "lock"],
  [/^camera…/i, "camera"],
  [/^(show in finder|open)\b/i, "folderOpen"],
  [/^copy\b/i, "copy"],
  [/^(add|new)\b/i, "add"],
  [/^play\b/i, "play"],
  [/^(make .*drops?|add drop|confirm .*drop|change all drops)\b/i, "drops"],
  [/^(move|jump to)\b/i, "next"],
  [/^(set mix|reset camera mix)\b/i, "tune"],
  [/^(edit…|edit$|project format|use these settings)/i, "settings"],
  [/^(keyboard shortcuts)\b/i, "keys"],
  [/^show\b/i, "look"],
  [/^paste\b/i, "copy"],
  [/^(confirm|fix it|bar lines are right)\b/i, "check"],
  [/^replace\b/i, "rerun"],
];

export function menuIcon(label: string): IconName | null {
  for (const [re, name] of RULES) if (re.test(label.trim())) return name;
  return null;
}
