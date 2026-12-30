/**
 * The icon a menu item gets from its words, so every menu in the app carries the same icons without each list
 * naming them: "Delete song" a bin, "Split here" the split, "Show in Finder" an open folder. The whole label has
 * to be one of the app's commands: a name (a camera called "Open Air") stays as it is.
 */
import type { IconName } from "./Icon";

const RULES: [RegExp, IconName][] = [
  [/^(delete( section| song| clip)?|remove( drop( \d+)?| camera| room sound| from BoothSync…| tracklist…)?|free up disk space)$/i, "delete"],
  [/^split (at playhead|here|song here)$/i, "split"],
  [/^merge (songs|with next|with previous)$/i, "merge"],
  [/^rename\b/i, "rename"],
  [/^(re-?cut( all)?|try another)$/i, "reroll"],
  [/^(re-?run analysis…?|read the playlist again|try again|replace…)$/i, "rerun"],
  [/^undo\b/i, "undo"],
  [/^redo\b/i, "redo"],
  [/^(reset( camera mix| edits…| every tool| the grade)?|back to what BoothSync found)$/i, "reset"],
  [/^unlock( cut| all cuts…)?$/i, "unlock"],
  [/^lock( cut)?$/i, "lock"],
  [/^camera…$/i, "camera"],
  [/^(show in finder|open)$/i, "folderOpen"],
  [/^(copy( folder path| grade)?|paste( grade| a path…)?)$/i, "copy"],
  [/^add (as clip|a clip for every drop|files…|folder…|(more |the )?track files…|the \d+ likely drops)$/i, "add"],
  [/^play (from 2 bars before|from start)$/i, "play"],
  [/^make it a drop$/i, "drops"],
  [/^move beat 1 one beat (earlier|later)$/i, "next"],
  [/^set mix$/i, "tune"],
  [/^presets$/i, "bookmark"],
  [/^save as a LUT…$/i, "export"],
  [/^(edit…|project format…|use these settings for (it|new projects))$/i, "settings"],
  [/^keyboard shortcuts$/i, "keys"],
  [/^show (cameras|program|in clips|in full set|the \w+ tour)$/i, "look"],
  [/^bar lines are right$/i, "check"],
];

export function menuIcon(label: string): IconName | null {
  for (const [re, name] of RULES) if (re.test(label.trim())) return name;
  return null;
}
