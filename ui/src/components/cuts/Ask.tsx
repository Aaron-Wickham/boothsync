/**
 * No silent overwrites (spec §5.2): a change at a level with more specific settings beneath it is held
 * and asked about inline, under its control. Nothing is sent until it is answered; Esc, a click
 * anywhere else or a timeline key cancels (the key then does what it always does). One answer sends
 * one request (one undo step). The question belongs to the level it was asked on.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Question } from "../../lib/cutsEdit";
import { Button } from "../../ui/Button";

export interface Pending {
  /** the control it belongs to (data-ask): its value shows the pending one */
  id: string;
  /** the level it was asked on (JSON of the Level) */
  level: string;
  value: unknown;
  /** the pending value in words: "every 4 beats" */
  preview: string;
  question: Question;
  send: (cover: boolean) => void;
}

export interface Asker {
  /** the pending question on the level shown, if any */
  pending: Pending | null;
  /** the value `id` shows: the pending one while it is asked about */
  shown: <V>(id: string, current: V) => V;
  /** send at once when nothing is beneath (`question` null), else hold it and ask; `level` defaults to the one shown */
  ask: (p: Omit<Pending, "question" | "level"> & { question: Question | null; level?: string }) => void;
  cancel: () => void;
}

const PASS = new Set(["Tab", "Shift", "Meta", "Control", "Alt", "CapsLock"]);

export function useAsk(levelKey: string): Asker {
  const [held, setHeld] = useState<Pending | null>(null);
  const cancel = useCallback(() => setHeld(null), []);
  // another level shown: its question is gone
  useEffect(() => {
    if (held && held.level !== levelKey) setHeld(null);
  }, [held, levelKey]);
  const pending = held && held.level === levelKey ? held : null;
  useEffect(() => {
    if (!pending) return;
    // a click anywhere outside the control and its question cancels. Only once the click is through: the question
    // going on the press moved what was under it, so the click landed on nothing
    let after: ReturnType<typeof setTimeout> | undefined;
    const up = () => {
      after = setTimeout(() => setHeld((h) => (h === pending ? null : h)), 0);
    };
    const down = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest(`[data-ask="${pending.id}"]`)) window.addEventListener("pointerup", up, { once: true, capture: true });
    };
    // Esc cancels (and goes no further: it doesn't also clear the selection); a timeline key cancels and then acts
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setHeld(null);
        return;
      }
      const el = e.target instanceof Element ? e.target : null;
      if (PASS.has(e.key) || el?.closest("[data-ask]")) return; // answering it, or moving focus to answer it
      setHeld(null);
    };
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      clearTimeout(after);
      window.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [pending]);
  const ask = useCallback<Asker["ask"]>(
    (p) => {
      if (!p.question) {
        setHeld(null);
        p.send(false);
      } else setHeld({ ...p, question: p.question, level: p.level ?? levelKey });
    },
    [levelKey],
  );
  const shown = useCallback(<V,>(id: string, current: V): V => (pending?.id === id ? (pending.value as V) : current), [pending]);
  return useMemo(() => ({ pending, shown, ask, cancel }), [pending, shown, ask, cancel]);
}

/** A question that opened under a tall control comes into view: unseen, it looks as if nothing happened. */
export const showQuestion = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest" });

/** A control with its question under it while one is pending for it. */
export function Asked({ id, asker, children }: { id: string; asker: Asker; children: ReactNode }) {
  const p = asker.pending?.id === id ? asker.pending : null;
  const answer = (cover: boolean) => {
    if (!p) return;
    asker.cancel();
    p.send(cover);
  };
  return (
    <div className="group" data-ask={id}>
      {children}
      {p && (
        <div ref={showQuestion} className="ask group" role="group" aria-label="Before this changes">
          <p className="t-label">{`${p.preview} · not changed yet`}</p>
          <p aria-live="polite">{p.question.text}</p>
          <div className="ask-answers">
            <Button onClick={() => answer(true)}>
              {p.question.change}
            </Button>
            <Button onClick={() => answer(false)}>
              {p.question.keep}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
