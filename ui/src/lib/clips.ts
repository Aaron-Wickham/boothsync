import type { Clip, ClipOp, ClipRecord } from "../api/types";

export const ADD_CLIP_LABEL = "Save clip";
export const RENAME_CLIP_LABEL = "Rename clip";
export const REMOVE_CLIP_LABEL = "Remove clip";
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
 * The bank as the ops will leave it, for rename / remove (the engine's answer replaces it). Adds are not
 * drawn early: the engine picks the span, the name and the id. A restore draws its clips as views of the
 * ones already known (unknown ones are kept out until the answer).
 */
export function applyClipOpsOptimistic(clips: Clip[], ops: ClipOp[]): Clip[] {
  let cur = clips;
  for (const op of ops) {
    if (op.op === "rename") {
      cur = cur.map((c) => (c.id === op.id ? { ...c, name: op.name === null ? c.name : op.name, auto_name: op.name === null && c.source === "drop" } : c));
    } else if (op.op === "remove") {
      cur = cur.filter((c) => c.id !== op.id);
    } else if (op.op === "restore") {
      const byId = new Map(cur.map((c) => [c.id, c]));
      cur = op.clips.flatMap((r) => {
        const known = byId.get(r.id);
        return known ? [{ ...known, start: r.start, end: r.end }] : [];
      });
    }
  }
  return cur;
}
