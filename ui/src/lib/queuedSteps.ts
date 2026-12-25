import { useCallback, useRef, useState } from "react";

/** The next undo or redo step as the screen shows it. */
export interface StepTop {
  label: string;
  /** its place in the one history (`nextStamp`) */
  at: number;
}

/** A change, an undo or a redo asked for and not settled yet, in the order they were asked for. */
export interface QueuedStep extends StepTop {
  kind: "change" | "undo" | "redo";
  /** which history it belongs to, for a hook that keeps several (a clip's edit) */
  scope: string;
}

/**
 * A hook's undo and redo steps as they will be once everything queued has landed: a change counts as a step from the
 * moment it is made (it can be undone while it saves), and an undo or redo moves its own step. A queued step that has
 * landed already changes nothing here, so it does not matter in which order the stacks and the queue are updated.
 */
export function projectSteps(stacks: { undo: StepTop[]; redo: StepTop[] }, queue: QueuedStep[]): { undo: StepTop[]; redo: StepTop[] } {
  let undo = [...stacks.undo];
  let redo = [...stacks.redo];
  for (const q of queue) {
    const inUndo = undo.find((s) => s.at === q.at);
    const inRedo = redo.find((s) => s.at === q.at);
    if (q.kind === "change" && !inUndo && !inRedo) {
      undo = [...undo, q];
      redo = [];
    } else if (q.kind === "undo" && inUndo) {
      undo = undo.filter((s) => s !== inUndo);
      redo = [...redo, inUndo];
    } else if (q.kind === "redo" && inRedo) {
      redo = redo.filter((s) => s !== inRedo);
      undo = [...undo, inRedo];
    }
  }
  return { undo, redo };
}

/** The last of a stack, or null. */
export const topOf = <T,>(stack: T[]): T | null => stack[stack.length - 1] ?? null;

export interface StepQueue {
  queue: QueuedStep[];
  /** the queue as it is now, for a handler that runs before the next render */
  now: () => QueuedStep[];
  /** Hold `step` until `run` settles (landed, refused or skipped). */
  hold: <T>(step: QueuedStep, run: () => Promise<T>) => Promise<T>;
}

export function useStepQueue(): StepQueue {
  const [queue, setQueue] = useState<QueuedStep[]>([]);
  const ref = useRef(queue);
  const set = useCallback((q: QueuedStep[]) => {
    ref.current = q;
    setQueue(q);
  }, []);
  const hold = useCallback(
    <T,>(step: QueuedStep, run: () => Promise<T>): Promise<T> => {
      set([...ref.current, step]);
      return run().finally(() => set(ref.current.filter((s) => s !== step)));
    },
    [set],
  );
  const now = useCallback(() => ref.current, []);
  return { queue, now, hold };
}
