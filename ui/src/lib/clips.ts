import type { Clip, ClipOp, ClipRecord } from "../api/types";

export const ADD_CLIP_LABEL = "Add clip";
export const RENAME_CLIP_LABEL = "Rename clip";
export const REMOVE_CLIP_LABEL = "Delete clip";
export const REMOVE_CLIPS_LABEL = "Delete clips";
export const ADD_EVERY_DROP_LABEL = "Add a clip for every drop";
export const FADE_OUT_LABEL = "Change the fade out";
export const POSTER_LABEL = "Change the poster";
/** engine NAME_MAX: a longer name gets 400 invalid_op */
export const CLIP_NAME_MAX = 80;

/** A clip view as the engine stores it (what `restore` takes). An automatic name goes back as null. */
export function toRecord(c: Clip): ClipRecord {
  return {
    id: c.id,
    start: c.start,
    end: c.end,
    name: c.auto_name ? null : c.name,
    source: c.source,
    drop_t: c.drop_t,
    created_at: c.created_at,
    // stored on the clip: a clip coming back (undo of a delete) takes them whole; one still in the bank keeps its own
    // (the engine takes only the name, the fade out and the poster from a snapshot, so undo never rewinds a clip's edit or export)
    fade_out_s: c.fade_out_s,
    ...(c.poster_t != null && { poster_t: c.poster_t }),
    edit_settings: c.edit_settings,
    effect_settings: c.effect_settings,
    last_export: c.last_export,
  };
}

export const toRecords = (clips: Clip[]): ClipRecord[] => clips.map(toRecord);

/** A blank name asks for the automatic one; otherwise trimmed. Null when the name is too long (the caller says what to do). */
export function cleanClipName(name: string): { name: string | null } | null {
  const n = name.trim();
  if (n.length > CLIP_NAME_MAX) return null;
  return { name: n === "" ? null : n };
}

/**
 * The bank as the ops will leave it, for rename / remove / set_fade_out (the engine's answer replaces it). Adds are not
 * drawn early: the engine picks the span, the name and the id. A restore is not drawn either (undo / redo
 * wait for the engine's answer).
 */
export function applyClipOpsOptimistic(clips: Clip[], ops: ClipOp[]): Clip[] {
  let cur = clips;
  for (const op of ops) {
    if (op.op === "rename") {
      cur = cur.map((c) => (c.id === op.id ? { ...c, name: op.name === null ? c.name : op.name, auto_name: op.name === null && c.source === "drop" } : c));
    } else if (op.op === "set_fade_out") {
      cur = cur.map((c) => (c.id === op.id ? { ...c, fade_out_s: op.seconds } : c));
    } else if (op.op === "set_poster") {
      cur = cur.map((c) => (c.id === op.id ? { ...c, poster_t: op.t } : c));
    } else if (op.op === "remove") {
      cur = cur.filter((c) => c.id !== op.id);
    }
  }
  return cur;
}
